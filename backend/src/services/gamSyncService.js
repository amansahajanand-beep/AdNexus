const {
  FULL_SYNC_DIM_SLICES,
  FULL_SYNC_METRIC_BATCHES,
  SAFE_METRICS,
  EXTENDED_GRAIN_METRICS,
  pickBestFullSlice,
} = require('../utils/fullReportSyncCatalog');
const {
  UNIFIED_GRAIN_METRICS,
  LEAN_SYNC_DIM_SLICES,
  CRITICAL_LEAN_SLICES,
  LEAN_SYNC_METRIC_ATTEMPTS,
  getMetricAttemptsForSlice,
  getSupplementalMetricBatchesForSlice,
} = require('../utils/warehouseGrain');
const { parseGamMetricValue, gamMoneyToDollars, coerceWarehouseRevenue, pickRowRevenueDollars } = require('../utils/gamReportMetrics');

/**
 * gamSyncService — fetches data from GAM and writes into PostgreSQL.
 * Called by BullMQ workers. Does NOT touch HTTP request/response.
 *
 * Tables:
 *   report_grain — typed unified grain (dashboard + Reporting SQL)
 *   report_adhoc — on-demand exotic Reporting queries (query cache)
 *   rollup_* — Dashboard KPI speed layer
 *   report_archive_manifest — S3 cold storage index (365+ days)
 */
const crypto  = require('crypto');
const { query, isPoolSaturated, poolStats } = require('../db');
const { requireClientId, tenantKey, getClientId } = require('../utils/clientContext');
const { singleflight } = require('../utils/singleflight');

/** Cap concurrent grain overview scans so they cannot empty the PG pool. */
const GRAIN_OVERVIEW_MAX = Math.max(1, parseInt(process.env.GRAIN_OVERVIEW_MAX || '4', 10) || 4);
const OVERVIEW_READ_TIMEOUT_MS = Math.max(
  3000,
  parseInt(process.env.OVERVIEW_STATEMENT_TIMEOUT_MS || '12000', 10) || 12000
);
/** Fail-fast probe for App rollups — avoid burning 12s on empty/locked tables. */
const APP_ROLLUP_PROBE_TIMEOUT_MS = Math.max(
  800,
  parseInt(process.env.APP_ROLLUP_PROBE_TIMEOUT_MS || '2500', 10) || 2500
);
let grainOverviewActive = 0;

function beginGrainOverview() {
  if (grainOverviewActive >= GRAIN_OVERVIEW_MAX || isPoolSaturated()) return false;
  grainOverviewActive += 1;
  return true;
}

function endGrainOverview() {
  grainOverviewActive = Math.max(0, grainOverviewActive - 1);
}
const {
  redisDel, redisDelByPattern, bumpCacheGeneration, TTL, redisGet, redisSet, MAX_REDIS_ARRAY_ITEMS,
} = require('../redisClient');
const { todayInTZ, shiftYMD, listDateWindowsNewestFirst, listDateWindowsOldestFirst } = require('../utils/datetime');
const { networkToday } = require('./networkTimezone');
const { normalizeReportRows, rowsHaveMetrics } = require('../utils/rowNormalize');
const {
  resolveInventoryFields,
  normalizeHost,
  domainFromAdUnit,
  subdomainFromAdUnit,
  isGamReportSiteHost,
} = require('../utils/adUnit');
const {
  resolveAppFields,
  expandAppFilterAliases,
  loadCachedAppPackageMaps,
  warmAppPackageMapsFromGrain,
  warmAppPackageMapsBounded,
  isLikelyAppPackage,
} = require('../utils/appIdentity');
const logger  = require('../utils/logger');
const {
  upsertGrainRows,
  rebuildRollupsFromGrain,
  upsertAppRollupsFromGrain,
  rebuildInventoryRollupsFromGrain,
  fetchGrainLegacyFromDB,
  fetchGrainLeanRowsFromDB,
  fetchGrainDomainTableRows,
  reportingTableLimit,
  EXPORT_ROW_LIMIT,
  rollupInvDomainExprSql,
  grainHasRichDimsForDate,
  listGrainDatesMissingRichDims,
  deleteStaleGrain,
  deleteThinGrainRows,
  deleteGrainForDate,
} = require('./reportGrainStore');
const archiveService = require('./reportArchiveService');

/** In-flight inventory rollup backfills — avoid stacking duplicate day rebuilds. */
const inventoryRollupBackfillInflight = new Set();
/** In-flight App ID rollup backfills (channel rollups omit inv_app). */
const appRollupBackfillInflight = new Set();

/**
 * Background rebuild of rollup_kpi_daily App ID rows for dates missing them.
 * Safe to call from request path — does not block the response.
 */
async function enqueueAppRollupBackfill(startDate, endDate) {
  const start = String(startDate || '').slice(0, 10);
  const end = String(endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return;
  const key = `${start}:${end}`;
  if (appRollupBackfillInflight.has(key)) return;
  appRollupBackfillInflight.add(key);
  setImmediate(async () => {
    try {
      const clientId = requireClientId();
      const { rows } = await query(
        `SELECT to_char(d::date, 'YYYY-MM-DD') AS day
         FROM generate_series($1::date, $2::date, '1 day'::interval) d
         WHERE EXISTS (
           SELECT 1 FROM report_grain g
           WHERE g.report_date = d::date
             AND g.client_id = $3::uuid
             AND g.slice_key = 'app_id'
           LIMIT 1
         )
         AND NOT EXISTS (
           SELECT 1 FROM rollup_kpi_daily r
           WHERE r.report_date = d::date
             AND r.client_id = $3::uuid
             AND NULLIF(TRIM(r.inv_app), '') IS NOT NULL
             AND COALESCE(NULLIF(TRIM(r.inv_domain), ''), '') = ''
             AND COALESCE(NULLIF(TRIM(r.inv_site), ''), '') = ''
             AND COALESCE(NULLIF(TRIM(r.inv_ad_unit), ''), '') = ''
           LIMIT 1
         )
         ORDER BY d
         LIMIT 120`,
        [start, end, clientId]
      );
      const dates = (rows || []).map((r) => r.day).filter(Boolean);
      if (!dates.length) return;
      logger.info(`App rollup backfill: upserting ${dates.length} day(s) ${dates[0]}..${dates[dates.length - 1]}`);
      // Upsert-only — never full DELETE rebuild (that locks rollup_kpi_daily and stalls reads).
      await upsertAppRollupsFromGrain(dates, 'app-rollup-backfill');
    } catch (e) {
      logger.warn('App rollup backfill failed:', e.message);
    } finally {
      appRollupBackfillInflight.delete(key);
    }
  });
}

/**
 * Background rebuild of rollup_inventory_kpi_daily for dates missing inventory Site labels.
 * Safe to call from request path — does not block the response.
 */
async function enqueueInventoryRollupBackfill(startDate, endDate) {
  const start = String(startDate || '').slice(0, 10);
  const end = String(endDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return;
  const key = `${start}:${end}`;
  if (inventoryRollupBackfillInflight.has(key)) return;
  inventoryRollupBackfillInflight.add(key);
  setImmediate(async () => {
    try {
      const { rows } = await query(
        `SELECT to_char(d::date, 'YYYY-MM-DD') AS day
         FROM generate_series($1::date, $2::date, '1 day'::interval) d
         WHERE NOT EXISTS (
           SELECT 1 FROM rollup_inventory_kpi_daily r
           WHERE r.report_date = d::date
             AND r.client_id = $3::uuid
           LIMIT 1
         )
         ORDER BY d
         LIMIT 120`,
        [start, end, requireClientId()]
      );
      const dates = (rows || []).map((r) => r.day).filter(Boolean);
      if (!dates.length) return;
      logger.info(`Inventory rollup backfill: rebuilding ${dates.length} day(s) ${dates[0]}..${dates[dates.length - 1]}`);
      await rebuildInventoryRollupsFromGrain(dates, 'inventory-rollup-backfill');
    } catch (e) {
      logger.warn('Inventory rollup backfill failed:', e.message);
    } finally {
      inventoryRollupBackfillInflight.delete(key);
    }
  });
}

function cleanInv(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '—' || /^\(not\s+applicable\)$/i.test(s)) return '';
  return s;
}

/** Expand UI App ID filters (package / name / numeric id) to every grain alias. */
function expandedAppFilterValues(apps = []) {
  return expandAppFilterAliases(apps, loadCachedAppPackageMaps())
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
}

/** Match assigned App IDs against inv_app (often a display name) and app-style ad units. */
function sqlAppMatchClause(params, apps, appExpr, adUnitExpr) {
  if (!apps?.length) return '';
  const expanded = expandedAppFilterValues(apps);
  if (!expanded.length) return '';
  params.push(expanded);
  const appIdx = params.length;
  const packages = expanded.filter((a) => isLikelyAppPackage(a) && String(a).includes('.'));
  if (!packages.length) {
    return ` AND ${appExpr} = ANY($${appIdx}::text[])`;
  }
  params.push(packages);
  return ` AND (
    ${appExpr} = ANY($${appIdx}::text[])
    OR ${adUnitExpr} LIKE ANY(ARRAY(SELECT p || '%' FROM unnest($${params.length}::text[]) AS p))
  )`;
}

/** Append app_id/app_name match using package↔name↔resolved-id aliases. */
function appendExpandedAppFilter(params, whereCore, apps) {
  const expanded = expandedAppFilterValues(apps);
  if (!expanded.length) return { whereCore, matched: false };
  // Every app_id-slice row carries app_id (checked: 0 of 232k rows without one), and alias
  // expansion always includes the package / numeric id. Match LOWER(app_id) on those only so the
  // partial index (client_id, report_date, LOWER(app_id)) is used — OR-ing app_name (no index)
  // made Postgres read every row of the day (~10x slower per query).
  // Names alone (no id resolved) still fall back to the app_name match.
  // Only on the app_id slice: other slices (inventory_core) may leave app_id empty.
  const appSlice = whereCore.includes("slice_key = 'app_id'");
  const ids = appSlice
    ? expanded.filter((v) => /^[\w-]+(\.[\w-]+)+$/.test(v) || /^\d+$/.test(v))
    : [];
  if (ids.length) {
    params.push(ids);
    return {
      whereCore: `${whereCore} AND LOWER(g.app_id) = ANY($${params.length}::text[])`,
      matched: true,
    };
  }
  params.push(expanded);
  return {
    whereCore: `${whereCore} AND (LOWER(COALESCE(g.app_id, '')) = ANY($${params.length}::text[])
      OR LOWER(COALESCE(g.app_name, '')) = ANY($${params.length}::text[]))`,
    matched: true,
  };
}

/**
 * Inventory filter field map (API query → stored columns / row fields):
 *   filters.domain     → inv_domain / domainName   (root domain)
 *   filters.site       → inv_site / siteUrl        (site URL host)
 *   filters.domainName → inv_ad_unit / site        (ad unit name)  [legacy param name]
 *   filters.domainId   → inv_app / appPackage      (app id/package) [legacy param name]
 */

/**
 * Hash a dimension-set so each unique combination gets one row per date.
 * Sorted keys → stable hash regardless of object property order.
 */
function dimHash(dimensions) {
  const stable = JSON.stringify(Object.keys(dimensions).sort().reduce((o, k) => {
    o[k] = dimensions[k]; return o;
  }, {}));
  return crypto.createHash('md5').update(stable).digest('hex').slice(0, 16);
}

function inventoryFieldsFromDimensions(dimensions = {}) {
  const adUnit = cleanInv(
    dimensions.AD_UNIT_NAME || dimensions.ad_unit_name || dimensions.site || ''
  );
  const gamSite = cleanInv(
    dimensions.URL_NAME || dimensions.url_name
    || dimensions.SITE_NAME || dimensions.site_name
    || dimensions.siteUrl || dimensions.gamSite || ''
  );
  const gamDomain = cleanInv(dimensions.DOMAIN || dimensions.domain || dimensions.domainName || '');
  const siteHost = normalizeHost(gamSite) || (isGamReportSiteHost(gamSite) ? gamSite : '');
  const inv = resolveInventoryFields(adUnit, siteHost || gamSite, gamDomain, siteHost || gamSite);

  let domainName = cleanInv(inv.domainName);
  if (!domainName || domainName === '—') {
    domainName = cleanInv(domainFromAdUnit(adUnit)) || cleanInv(gamDomain);
  }

  let siteUrl = siteHost || normalizeHost(inv.siteName) || '';
  if (!siteUrl) {
    siteUrl = cleanInv(subdomainFromAdUnit(adUnit)) || '';
  }

  const appFields = resolveAppFields({
    ...dimensions,
    MOBILE_APP_NAME: dimensions.MOBILE_APP_NAME || dimensions.mobile_app_name,
    MOBILE_APP_RESOLVED_ID: dimensions.MOBILE_APP_RESOLVED_ID || dimensions.mobile_app_resolved_id,
    appPackage: dimensions.appPackage,
    appId: dimensions.appId,
    appName: dimensions.appName,
  });
  const appId = cleanInv(
    (appFields.appPackage && appFields.appPackage !== '—' ? appFields.appPackage : '')
    || (appFields.gamResolvedId && appFields.gamResolvedId !== '—' ? appFields.gamResolvedId : '')
    || dimensions.MOBILE_APP_NAME
    || dimensions.mobile_app_name
  );

  return {
    domainName: domainName && domainName !== '—' ? domainName : '',
    siteUrl: siteUrl || '',
    adUnit,
    appId: appId || '',
    appName: appFields.appName && appFields.appName !== '—' ? appFields.appName : '',
    appPackage: appFields.appPackage && appFields.appPackage !== '—' ? appFields.appPackage : '',
  };
}

function attachInventoryDimensions(dimensions = {}) {
  const inv = inventoryFieldsFromDimensions(dimensions);
  const out = { ...dimensions };
  if (inv.adUnit) {
    out.AD_UNIT_NAME = out.AD_UNIT_NAME || inv.adUnit;
    out.ad_unit_name = inv.adUnit;
    out.site = inv.adUnit;
  }
  if (inv.domainName) {
    out.domainName = inv.domainName;
    out.domain = inv.domainName;
    if (!out.DOMAIN) out.DOMAIN = inv.domainName;
  }
  if (inv.siteUrl) {
    out.siteUrl = inv.siteUrl;
    out.gamSite = out.gamSite || inv.siteUrl;
    out.siteName = out.siteName || inv.siteUrl;
    out.site_name = out.site_name || inv.siteUrl;
  }
  if (inv.appId) {
    out.appId = inv.appId;
    out.appPackage = inv.appPackage || inv.appId;
  }
  if (inv.appName) out.appName = inv.appName;
  if (out.MOBILE_APP_NAME) out.mobile_app_name = out.MOBILE_APP_NAME;
  if (out.MOBILE_APP_RESOLVED_ID) out.mobile_app_resolved_id = out.MOBILE_APP_RESOLVED_ID;
  return { dimensions: out, inv };
}

function mergeMetricObjects(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    if (v == null || v === '') continue;
    const n = Number(v);
    const m = Number(out[k]);
    if (Number.isFinite(n) && Number.isFinite(m) && !/rate|ctr|ecpm|cpm|fill/i.test(k)) {
      out[k] = m + n;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Collapse rows that share (report_date, dim_hash) so a single INSERT…ON CONFLICT
 * batch never tries to update the same target row twice (Postgres error).
 */
function dedupeRowsByDimHash(rows = []) {
  const order = [];
  const byKey = new Map();
  for (const row of rows) {
    const { dimensions, inv } = attachInventoryDimensions(row.dimensions || {});
    const hash = dimHash(dimensions);
    const reportDate = row.report_date;
    const key = `${reportDate}\0${hash}`;
    const existing = byKey.get(key);
    if (!existing) {
      const next = {
        report_date: reportDate,
        dimensions,
        metrics: { ...(row.metrics || {}) },
        currency: row.currency || 'USD',
        inv,
        slice_key: row.slice_key,
        dim_keys: row.dim_keys,
        metric_keys: row.metric_keys,
      };
      byKey.set(key, next);
      order.push(key);
      continue;
    }
    existing.metrics = mergeMetricObjects(existing.metrics, row.metrics);
    if (row.currency) existing.currency = row.currency;
  }
  return order.map((k) => byKey.get(k));
}

async function insertRowsInto(_table, rows, syncType) {
  if (!rows.length) return 0;
  const deduped = dedupeRowsByDimHash(rows);
  if (deduped.length < rows.length) {
    logger.info(`[${syncType}] Deduped ${rows.length} → ${deduped.length} rows before grain upsert`);
  }
  return upsertGrainRows(deduped, syncType);
}

/**
 * Historical past data → report_daily (yesterday / 7d / 30d / backfill).
 */
async function upsertRows(rows, syncType) {
  const upserted = await insertRowsInto('report_grain', rows, syncType);
  logger.info(`[${syncType}] Upserted ${upserted} rows into report_grain`);
  return upserted;
}

/**
 * Replace historical rows for the dates present in `rows`.
 * Upserts rich rows first; only deletes thin (non-country/device) rows so the
 * dashboard never sees an empty day mid-sync.
 */
async function replaceHistoricalRows(rows, syncType = 'sync-day') {
  const dates = [...new Set(
    (rows || []).map((r) => toYmd(r.report_date)).filter(Boolean)
  )];
  if (!rows?.length) {
    if (dates.length) {
      for (const d of dates) {
        await deleteGrainForDate(d);
      }
      try {
        await query(
          `DELETE FROM rollup_kpi_daily WHERE client_id = $2::uuid AND report_date = ANY($1::date[])`,
          [dates, requireClientId()]
        );
        await query(
          `DELETE FROM rollup_dim_daily WHERE client_id = $2::uuid AND report_date = ANY($1::date[])`,
          [dates, requireClientId()]
        );
      } catch (_) { /* rollup tables may not exist yet */ }
    }
    return 0;
  }

  const syncStartedAt = new Date();
  const upserted = await upsertRows(rows, syncType);

  if (dates.length) {
    try {
      await deleteStaleGrain(dates, syncStartedAt);
    } catch (e) {
      logger.warn(`[${syncType}] stale grain cleanup skipped:`, e.message);
    }
    try {
      await deleteThinGrainRows(dates);
    } catch (e) {
      logger.warn(`[${syncType}] thin-row cleanup skipped:`, e.message);
    }
    try {
      await rebuildRollupsForDates(dates, syncType);
    } catch (e) {
      logger.warn(`[${syncType}] rollup rebuild skipped:`, e.message);
    }
    try {
      const { rebuildNetworkRollupsFromGrain } = require('./networkRollupStore');
      await rebuildNetworkRollupsFromGrain(dates, syncType);
    } catch (e) {
      logger.warn(`[${syncType}] network rollup rebuild skipped:`, e.message);
    }
  }
  return upserted;
}

/**
 * Present-day cron snapshot → report_present.
 * Upsert first, then drop stale rows — never leave the table empty mid-sync
 * (that forced dashboard onto live GAM ~70s).
 */
async function replacePresentRows(rows, syncType = 'sync-today') {
  const today = todayInTZ();
  const todayRows = (rows || []).filter((r) => toYmd(r.report_date) === today);

  if (!todayRows.length) {
    await deleteGrainForDate(today);
    try {
      await query(
        `DELETE FROM rollup_kpi_daily WHERE client_id = $2::uuid AND report_date = $1::date`,
        [today, requireClientId()]
      );
      await query(
        `DELETE FROM rollup_dim_daily WHERE client_id = $2::uuid AND report_date = $1::date`,
        [today, requireClientId()]
      );
    } catch (_) { /* ignore */ }
    logger.info(`[${syncType}] No today rows — cleared today's report_grain`);
    return 0;
  }

  const syncStartedAt = new Date();
  const upserted = await insertRowsInto('report_grain', todayRows, syncType);
  logger.info(`[${syncType}] Upserted ${upserted} rows into report_grain (today=${today})`);

  try {
    await deleteStaleGrain([today], syncStartedAt);
  } catch (e) {
    logger.warn(`[${syncType}] stale grain cleanup skipped:`, e.message);
  }

  try {
    await rebuildRollupsForDates([today], syncType);
  } catch (e) {
    logger.warn(`[${syncType}] rollup rebuild skipped:`, e.message);
  }
  return upserted;
}

/** True when the requested range includes the current business day. */
function rangeIncludesToday(startDate, endDate) {
  const today = todayInTZ();
  return startDate <= today && today <= endDate;
}

function toYmd(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * Legacy no-op — report_grain holds today and history in one table.
 */
async function migrateStalePresentToDaily(_syncType = 'migrate-present') {
  return 0;
}

/**
 * Legacy no-op — promote/migrate retired with unified report_grain.
 */
async function promotePresentToDaily(_syncType = 'promote-present') {
  return 0;
}

/**
 * Persist rows into the correct table(s):
 *   - today's rows → report_present (clear previous snapshot first)
 *   - past rows    → report_daily (keep history for yesterday / 7d / 30d)
 */
async function persistSyncedRows(rows, syncType = 'sync') {
  const today = todayInTZ();
  const presentRows = (rows || []).filter((r) => String(r.report_date || '').slice(0, 10) === today);
  const pastRows = (rows || []).filter((r) => {
    const d = String(r.report_date || '').slice(0, 10);
    return d && d !== today;
  });

  let total = 0;
  if (syncType === 'sync-today' || presentRows.length) {
    total += await replacePresentRows(presentRows, syncType);
  }
  if (pastRows.length) {
    total += await replaceHistoricalRows(pastRows, syncType);
  }
  return total;
}

/**
 * Fetch rows for a date range from the correct tables:
 *   today overlap → report_present
 *   past overlap  → report_daily
 */
async function fetchFromDB(startDate, endDate) {
  const { hotStart, hotEnd, coldStart, coldEnd } = archiveService.splitDateRange(startDate, endDate);
  let rows = [];

  if (hotStart && hotEnd && hotStart <= hotEnd) {
    rows = rows.concat(await fetchGrainLegacyFromDB(hotStart, hotEnd));
  }

  if (coldStart && coldEnd && coldStart <= coldEnd && archiveService.isArchiveEnabled()) {
    const clientId = requireClientId();
    const archived = await archiveService.fetchArchivedGrain(clientId, coldStart, coldEnd);
    rows = rows.concat(archived.map(archiveService.archivedGrainToLegacy));
  }

  return rows.sort((a, b) => String(b.report_date).localeCompare(String(a.report_date)));
}

function toDollarsLean(n) {
  return gamMoneyToDollars(n);
}

/** GAM money in metrics JSONB — prefer Total revenue (ALL), skip zero CPM stub. */
function leanRevenueSqlFragments() {
  const allRevRaw = `NULLIF(NULLIF(metrics->>'TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE','')::double precision, 0)`;
  const cpcRevRaw = `NULLIF(NULLIF(metrics->>'TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE','')::double precision, 0)`;
  const legacyRevRaw = `NULLIF(metrics->>'revenue','')::double precision`;
  const revenueRawExpr = `COALESCE(${allRevRaw}, ${cpcRevRaw}, ${legacyRevRaw}, 0)`;
  // Sync stores dollars. Only treat classic GAM micros bands as micros:
  // 1000..999999 (sub-$1) and >=1e9 (clearly ≥$1000 in micros). Never ÷1e6
  // mid-range dollar totals (that turned $4.5M range totals into $4.50).
  const revenueExpr = `CASE
    WHEN ABS(${revenueRawExpr}) >= 1e9 THEN ${revenueRawExpr} / 1000000.0
    WHEN ABS(${revenueRawExpr}) >= 1000 AND ABS(${revenueRawExpr}) < 1e6
      AND ${revenueRawExpr} = FLOOR(${revenueRawExpr}) THEN ${revenueRawExpr} / 1000000.0
    WHEN ABS(${revenueRawExpr}) > 0 AND ABS(${revenueRawExpr}) < 1 THEN ${revenueRawExpr}
    ELSE ${revenueRawExpr}
  END`;
  return { revenueRawExpr, revenueExpr };
}

/** Map flat SQL dashboard rows into the canonical report shape (no heavy JSONB normalize). */
function mapLeanDbRow(r) {
  const impression = Math.round(Number(r.impression) || 0);
  const revenue = coerceWarehouseRevenue(r.revenue_raw, impression);
  const clicks = Math.round(Number(r.clicks) || 0);
  let viewableRate = Number(r.viewable_raw) || 0;
  if (viewableRate > 0 && viewableRate <= 1) viewableRate = +(viewableRate * 100).toFixed(2);
  else viewableRate = +Number(viewableRate || 0).toFixed(2);
  const ecpm = impression > 0 && revenue > 0 ? +((revenue / impression) * 1000).toFixed(2) : 0;
  const ctr = impression > 0 && clicks > 0 ? +((clicks / impression) * 100).toFixed(4) : 0;
  const adUnit = r.ad_unit || r.inv_ad_unit || '';
  const domainName = r.domain_name || r.inv_domain || '';
  const siteUrl = r.site_url || r.inv_site || '';
  const appId = r.app_id || r.inv_app || '';
  return {
    date: r.report_date,
    report_date: r.report_date,
    country: r.country || '',
    device: r.device || '',
    site: adUnit || '—',
    AD_UNIT_NAME: adUnit,
    ad_unit_name: adUnit,
    domainName: domainName || '',
    domain: domainName || '',
    siteUrl: siteUrl || '',
    gamSite: siteUrl || '',
    siteName: siteUrl || '',
    appId: appId || '',
    appPackage: appId || '',
    impression,
    revenue,
    clicks,
    ctr,
    viewableRate,
    ecpm,
    currency: r.currency || 'USD',
  };
}

function rowsHaveLeanMetrics(rows = []) {
  for (const r of rows) {
    if ((Number(r.revenue) || 0) > 0 || (Number(r.impression) || 0) > 0) return true;
  }
  return false;
}

/**
 * Fast dashboard read: flat columns + optional SQL inventory/country filters.
 * Prefer inv_* columns (filled by hourly cron / sync), then JSONB fallbacks.
 *
 * Filter opts map to inventory UI:
 *   domains → filters.domain, sites → filters.site,
 *   adUnitNames → filters.domainName, apps → filters.domainId
 */
async function fetchLeanRowsFromDB(startDate, endDate, opts = {}) {
  const { hotStart, hotEnd, coldStart, coldEnd } = archiveService.splitDateRange(startDate, endDate);
  let rows = [];

  if (hotStart && hotEnd && hotStart <= hotEnd) {
    rows = rows.concat(await fetchGrainLeanRowsFromDB(hotStart, hotEnd, opts));
  }

  if (coldStart && coldEnd && coldStart <= coldEnd && archiveService.isArchiveEnabled()) {
    const clientId = requireClientId();
    const archived = await archiveService.fetchArchivedGrain(clientId, coldStart, coldEnd);
    const legacy = archived.map((r) => {
      const leg = archiveService.archivedGrainToLegacy(r);
      return {
        report_date: String(leg.report_date).slice(0, 10),
        country: leg.dimensions.COUNTRY_NAME || '',
        device: leg.dimensions.DEVICE_CATEGORY_NAME || '',
        ad_unit: leg.dimensions.AD_UNIT_NAME || '',
        domain_name: leg.dimensions.DOMAIN || leg.dimensions.domainName || '',
        site_url: leg.dimensions.siteUrl || leg.dimensions.SITE_NAME || '',
        app_id: leg.dimensions.MOBILE_APP_RESOLVED_ID || leg.dimensions.MOBILE_APP_NAME || '',
        impression: Number(leg.metrics.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS) || 0,
        revenue_raw: Number(leg.metrics.revenue) || 0,
        viewable_raw: Number(leg.metrics.TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE) || 0,
        clicks: Number(leg.metrics.TOTAL_LINE_ITEM_LEVEL_CLICKS) || 0,
        currency: leg.currency || 'USD',
      };
    });
    rows = rows.concat(legacy);
  }

  return rows.map(mapLeanDbRow);
}

async function resolveGrainClientId() {
  const id = getClientId();
  if (id) return id;
  const { rows } = await query(
    `SELECT client_id FROM report_grain WHERE client_id IS NOT NULL LIMIT 1`
  );
  if (rows[0]?.client_id) return rows[0].client_id;
  return requireClientId();
}

/**
 * App ID overview from dedicated app rollup rows (fast path).
 * Falls back to app_id grain when rollups are not yet rebuilt.
 */
async function fetchAppSliceOverviewFromRollup(startDate, endDate, opts = {}) {
  const apps = (opts.apps || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!apps.length) return null;
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, {
    ...opts,
    apps,
    domains: [],
    sites: [],
    adUnitNames: [],
  });
  const { rows } = await query(
    `SELECT
       COALESCE(SUM(impressions), 0)::float8 AS impressions,
       COALESCE(SUM(revenue), 0)::float8 AS revenue,
       COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
       COALESCE(SUM(grain_count), 0)::int AS row_count
     FROM rollup_kpi_daily
     WHERE TRUE${filterExtra}`,
    filterParams,
    { statementTimeoutMs: APP_ROLLUP_PROBE_TIMEOUT_MS }
  );
  const t = rows[0] || {};
  const impressions = Number(t.impressions) || 0;
  const revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  const rowCount = Number(t.row_count) || 0;
  if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;
  return {
    impressions: Math.round(impressions),
    revenue,
    viewability: impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0,
    rowCount,
    source: 'rollup-app',
  };
}

/**
 * App ID dashboard bundle from dedicated app rollup rows (fail-fast).
 */
async function fetchAppSliceDashboardFromRollup(startDate, endDate, opts = {}) {
  const apps = (opts.apps || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!apps.length) return null;
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, {
    ...opts,
    apps,
    domains: [],
    sites: [],
    adUnitNames: [],
  });
  const fromSql = `FROM rollup_kpi_daily WHERE TRUE${filterExtra}`;
  const tableLimit = Math.min(Math.max(parseInt(opts.tableLimit, 10) || 2500, 50), 5000);
  const timeout = { statementTimeoutMs: APP_ROLLUP_PROBE_TIMEOUT_MS };

  const [totalsRes, trendRes] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(impressions), 0)::float8 AS impressions,
         COALESCE(SUM(revenue), 0)::float8 AS revenue,
         COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
         COALESCE(SUM(clicks), 0)::float8 AS clicks,
         COALESCE(SUM(grain_count), 0)::int AS row_count
       ${fromSql}`,
      filterParams,
      timeout
    ),
    query(
      `SELECT
         to_char(report_date, 'YYYY-MM-DD') AS date,
         COALESCE(SUM(revenue), 0)::float8 AS earning,
         COALESCE(SUM(impressions), 0)::float8 AS impressions
       ${fromSql}
       GROUP BY report_date
       ORDER BY report_date`,
      filterParams,
      timeout
    ),
  ]);

  const t = totalsRes.rows[0] || {};
  const impressions = Number(t.impressions) || 0;
  const revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  const clicks = Number(t.clicks) || 0;
  const grainCount = Number(t.row_count) || 0;
  if (!grainCount || (impressions <= 0 && revenue <= 0)) return null;

  const tableRows = await fetchBundleDomainTableFromRollup(
    startDate,
    endDate,
    {
      ...opts,
      apps,
      domains: [],
      sites: [],
      adUnitNames: [],
      rollupTable: 'channel',
      statementTimeoutMs: APP_ROLLUP_PROBE_TIMEOUT_MS,
    },
    tableLimit
  ).catch(() => []);

  const trend = (trendRes.rows || []).map((r) => {
    const imps = Math.round(Number(r.impressions) || 0);
    return {
      date: r.date,
      earning: coerceWarehouseRevenue(r.earning, imps),
      impressions: imps,
    };
  });
  const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
  return {
    summary: {
      totalEarning: +Number(revenue).toFixed(2),
      totalEarningChange: 0,
      selectRange: +Number(revenue).toFixed(2),
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: Math.round(impressions),
      pageViewsChange: 0,
      impressions: Math.round(impressions),
      impressionsChange: 0,
      clicks: Math.round(clicks),
      clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue: +Number(revenue).toFixed(2),
      revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability,
      viewabilityChange: 0,
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated: grainCount > tableRows.length,
      allRows: false,
      compact: true,
    },
    grainCount: grainCount || tableRows.length,
    source: 'rollup-app',
  };
}

/**
 * App ID filter prefers app rollups; grain is a timed fallback.
 * Returns overview totals or null.
 */
async function fetchAppSliceOverviewFromGrain(startDate, endDate, opts = {}) {
  const apps = (opts.apps || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!apps.length) return null;

  const rolled = await fetchAppSliceOverviewFromRollup(startDate, endDate, opts).catch((e) => {
    logger.warn('App rollup overview failed:', e.message);
    return null;
  });
  if (rolled) return rolled;
  enqueueAppRollupBackfill(startDate, endDate).catch(() => {});

  if (!beginGrainOverview()) {
    logger.warn(
      `Overview app grain skipped — pool busy active=${grainOverviewActive} ${JSON.stringify(poolStats())}`
    );
    return null;
  }
  try {
    const clientId = await resolveGrainClientId();
    const params = [clientId, startDate, endDate];
    const expanded = expandedAppFilterValues(apps);
    if (!expanded.length) return null;
    params.push(expanded);
    const appIdx = params.length;

    // Lightweight scan — app_id/app_name live on grain; skip dim joins.
    const { rows } = await query(
      `SELECT
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue,
         COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)::float8 AS viewable_weight,
         COUNT(*)::int AS row_count
       FROM report_grain g
       WHERE g.client_id = $1::uuid
         AND g.report_date BETWEEN $2::date AND $3::date
         AND g.slice_key = 'app_id'
         AND (
           LOWER(COALESCE(NULLIF(g.app_id, ''), g.app_name, '')) = ANY($${appIdx}::text[])
         )`,
      params,
      { statementTimeoutMs: OVERVIEW_READ_TIMEOUT_MS }
    );
    const t = rows[0] || {};
    const impressions = Number(t.impressions) || 0;
    const revenue = coerceWarehouseRevenue(t.revenue, impressions);
    const viewableWeight = Number(t.viewable_weight) || 0;
    const rowCount = Number(t.row_count) || 0;
    if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;
    return {
      impressions: Math.round(impressions),
      revenue,
      viewability: impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0,
      rowCount,
      source: 'grain-app',
    };
  } finally {
    endGrainOverview();
  }
}

/**
 * App ID table/trend bundle — rollup first, timed grain fallback.
 */
async function fetchAppSliceDashboardBundle(startDate, endDate, opts = {}) {
  const apps = (opts.apps || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!apps.length) return null;

  const rolled = await fetchAppSliceDashboardFromRollup(startDate, endDate, opts).catch((e) => {
    logger.warn('App rollup dashboard failed:', e.message);
    return null;
  });
  if (rolled) return rolled;
  enqueueAppRollupBackfill(startDate, endDate).catch(() => {});

  try {
    const clientId = await resolveGrainClientId();
    const tableLimit = Math.min(Math.max(parseInt(opts.tableLimit, 10) || 2500, 50), 5000);
    const grainTimeout = Math.max(OVERVIEW_READ_TIMEOUT_MS, 15000);

    const baseParams = [clientId, startDate, endDate];
    const expanded = expandedAppFilterValues(apps);
    if (!expanded.length) return null;
    baseParams.push(expanded);
    const appIdx = baseParams.length;
    const appClause = ` AND LOWER(COALESCE(NULLIF(g.app_id, ''), g.app_name, '')) = ANY($${appIdx}::text[])`;

    const { rows: totalsRows } = await query(
      `SELECT
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue,
         COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)::float8 AS viewable_weight,
         COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
         COUNT(*)::int AS row_count
       FROM report_grain g
       WHERE g.client_id = $1::uuid
         AND g.report_date BETWEEN $2::date AND $3::date
         AND g.slice_key = 'app_id'
         ${appClause}`,
      baseParams,
      { statementTimeoutMs: grainTimeout }
    );
    const t = totalsRows[0] || {};
    const impressions = Number(t.impressions) || 0;
    const revenue = coerceWarehouseRevenue(t.revenue, impressions);
    const viewableWeight = Number(t.viewable_weight) || 0;
    const clicks = Number(t.clicks) || 0;
    const grainCount = Number(t.row_count) || 0;
    if (!grainCount || (impressions <= 0 && revenue <= 0)) return null;

    const { rows: trendRaw } = await query(
      `SELECT
         to_char(g.report_date, 'YYYY-MM-DD') AS date,
         COALESCE(SUM(g.revenue), 0)::float8 AS earning,
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions
       FROM report_grain g
       WHERE g.client_id = $1::uuid
         AND g.report_date BETWEEN $2::date AND $3::date
         AND g.slice_key = 'app_id'
         ${appClause}
       GROUP BY g.report_date
       ORDER BY g.report_date`,
      baseParams,
      { statementTimeoutMs: grainTimeout }
    );
    const trend = trendRaw.map((r) => {
      const impressions = Math.round(Number(r.impressions) || 0);
      return {
        date: r.date,
        earning: coerceWarehouseRevenue(r.earning, impressions),
        impressions,
      };
    });

    const startMs = new Date(`${startDate}T12:00:00`).getTime();
    const endMs = new Date(`${endDate}T12:00:00`).getTime();
    const dayCount = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
    const perDay = Math.max(15, Math.min(400, Math.ceil(tableLimit / dayCount)));
    const tableParams = [...baseParams, perDay, tableLimit];
    const byCountry = Boolean(opts.groupByCountry || (opts.countryNames || []).length);
    const countrySelect = byCountry
      ? `COALESCE(NULLIF(TRIM(dc.name), ''), '') AS country`
      : `'' AS country`;
    const countryGroup = byCountry ? `, COALESCE(NULLIF(TRIM(dc.name), ''), '')` : '';
    const countryJoin = byCountry
      ? `LEFT JOIN dim_country dc ON dc.id = g.country_id`
      : '';
    const { rows: tableRaw } = await query(
      `WITH agg AS (
         SELECT
           g.report_date,
           '' AS domain_name,
           '' AS site_url,
           '' AS ad_unit,
           COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '') AS app_id,
           ${countrySelect},
           COALESCE(SUM(g.impressions), 0)::float8 AS impression,
           COALESCE(SUM(g.revenue), 0)::float8 AS revenue_raw,
           CASE WHEN COALESCE(SUM(g.impressions), 0) > 0
             THEN COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)
                  / COALESCE(SUM(g.impressions), 0)
             ELSE 0
           END AS viewable_raw,
           COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
           SUM(g.unfilled)::float8 AS unfilled,
           COALESCE(MAX(g.currency), 'USD') AS currency
         FROM report_grain g
         ${countryJoin}
         WHERE g.client_id = $1::uuid
           AND g.report_date BETWEEN $2::date AND $3::date
           AND g.slice_key = 'app_id'
           ${appClause}
         GROUP BY g.report_date, COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '')${countryGroup}
         HAVING COALESCE(SUM(g.impressions), 0) > 0 OR COALESCE(SUM(g.revenue), 0) > 0
       ),
       ranked AS (
         SELECT *,
           ROW_NUMBER() OVER (
             PARTITION BY report_date
             ORDER BY revenue_raw DESC, impression DESC
           ) AS day_rank
         FROM agg
       )
       SELECT
         to_char(report_date, 'YYYY-MM-DD') AS report_date,
         domain_name, site_url, ad_unit, app_id, country,
         impression, revenue_raw, viewable_raw, clicks, unfilled, currency
       FROM ranked
       WHERE day_rank <= $${tableParams.length - 1}
       ORDER BY day_rank ASC, report_date DESC, revenue_raw DESC
       LIMIT $${tableParams.length}`,
      tableParams,
      { statementTimeoutMs: grainTimeout }
    );
    const tableRows = (tableRaw || []).map(mapDomainTableRow);

    const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
    return {
      summary: {
        totalEarning: +Number(revenue).toFixed(2),
        totalEarningChange: 0,
        selectRange: +Number(revenue).toFixed(2),
        selectRangeChange: 0,
        last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
        last7DaysChange: 0,
        pageViews: Math.round(impressions),
        pageViewsChange: 0,
        impressions: Math.round(impressions),
        impressionsChange: 0,
        clicks: Math.round(clicks),
        clicksChange: 0,
        ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
        revenue: +Number(revenue).toFixed(2),
        revenueChange: 0,
        ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
        ecpmChange: 0,
        viewability,
        viewabilityChange: 0,
        currency: opts.currency || 'USD',
      },
      trend,
      charts: { revenue: [], device: [], country: [], performance: [] },
      rows: tableRows,
      pagination: {
        totalRows: tableRows.length,
        returnedRows: tableRows.length,
        truncated: grainCount > tableRows.length,
        allRows: false,
        compact: true,
      },
      grainCount,
      source: 'grain-app',
    };
  } catch (e) {
    logger.warn('App grain dashboard fallback failed:', e.message);
    return null;
  }
}

/** GAM Site hosts: request (gameN/quizN) vs ad-slot (d1.domain). */
function classifySiteHostSelection(selectedSites = []) {
  const sites = (selectedSites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!sites.length) return 'none';
  if (sites.every((s) => /^d\d+\./i.test(s))) return 'slot';
  if (sites.every((s) => !/^d\d+\./i.test(s))) return 'request';
  return 'mixed';
}

/**
 * Site filter must cover two host namespaces:
 *   - inventory_core SITE_NAME (request hosts: gameN / quizN)
 *   - rollup inv_site (ad-unit slot hosts: d1.domain)
 * Request-only filters must use grain-site only — channel rollups inflate totals vs table rows.
 */
function mergeSiteFilterBundles(rollupBundle, coreBundle, selectedSites = []) {
  const kind = classifySiteHostSelection(selectedSites);
  if (kind === 'request') return coreBundle || null;
  if (kind === 'slot') return rollupBundle || null;
  if (!rollupBundle) return coreBundle || null;
  if (!coreBundle) return rollupBundle || null;

  const selected = new Set(
    (selectedSites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
  );
  const keyOf = (r) => String(r.siteUrl || r.gamSite || r.siteName || '').trim().toLowerCase();
  const inSelected = (r) => {
    if (!selected.size) return true;
    const k = keyOf(r);
    return k && selected.has(k);
  };

  const rollupRows = (rollupBundle.rows || []).filter(inSelected);
  const coreRows = (coreBundle.rows || []).filter(inSelected);
  const rollupKeys = new Set(rollupRows.map(keyOf).filter(Boolean));
  const coreKeys = new Set(coreRows.map(keyOf).filter(Boolean));

  // Prefer inventory_core when the same host exists in both; keep rollup-only slot hosts.
  const merged = [];
  for (const r of coreRows) merged.push(r);
  for (const r of rollupRows) {
    const k = keyOf(r);
    if (k && coreKeys.has(k)) continue;
    merged.push(r);
  }
  if (!merged.length) {
    if (kind === 'request') return coreBundle || null;
    if (kind === 'slot') return rollupBundle || null;
    return (Number(coreBundle.summary?.revenue) || 0) >= (Number(rollupBundle.summary?.revenue) || 0)
      ? coreBundle
      : rollupBundle;
  }

  let impressions = 0;
  let revenue = 0;
  let clicks = 0;
  let viewableWeight = 0;
  for (const r of merged) {
    const imp = Number(r.impression) || 0;
    const rev = Number(r.revenue) || 0;
    impressions += imp;
    revenue += rev;
    clicks += Number(r.clicks) || 0;
    viewableWeight += ((Number(r.viewableRate) || 0) / 100) * imp;
  }
  revenue = +revenue.toFixed(2);
  const viewability = impressions > 0 ? +(viewableWeight / impressions * 100).toFixed(1) : 0;

  const trendMap = new Map();
  for (const t of [...(rollupBundle.trend || []), ...(coreBundle.trend || [])]) {
    // Recompute trend from merged rows only (avoid double-count).
  }
  for (const r of merged) {
    const date = r.date || r.report_date;
    if (!date) continue;
    const prev = trendMap.get(date) || { date, earning: 0, impressions: 0 };
    prev.earning += Number(r.revenue) || 0;
    prev.impressions += Number(r.impression) || 0;
    trendMap.set(date, prev);
  }
  const trend = [...trendMap.values()]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((t) => ({
      date: t.date,
      earning: +Number(t.earning).toFixed(2),
      impressions: Math.round(t.impressions),
    }));

  return {
    summary: {
      totalEarning: revenue,
      totalEarningChange: 0,
      selectRange: revenue,
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: Math.round(impressions),
      pageViewsChange: 0,
      impressions: Math.round(impressions),
      impressionsChange: 0,
      clicks: Math.round(clicks),
      clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue,
      revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability,
      viewabilityChange: 0,
      currency: coreBundle.summary?.currency || rollupBundle.summary?.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: merged,
    pagination: {
      totalRows: merged.length,
      returnedRows: merged.length,
      truncated: false,
      allRows: false,
      compact: true,
    },
    grainCount: (rollupBundle.grainCount || 0) + (coreBundle.grainCount || 0),
    source: 'site-merge',
    _debug: {
      rollupHosts: rollupKeys.size,
      coreHosts: coreKeys.size,
      merged: merged.length,
    },
  };
}

async function fetchRollupSiteOverview(startDate, endDate, opts = {}) {
  const sites = (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!sites.length) return null;
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, {
    ...opts,
    sites,
    apps: [],
    skipAdUnitLike: true,
  });
  const { rows } = await query(
    `SELECT
       COALESCE(SUM(impressions), 0)::float8 AS impressions,
       COALESCE(SUM(revenue), 0)::float8 AS revenue,
       COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
       COALESCE(SUM(grain_count), 0)::int AS row_count
     FROM rollup_kpi_daily
     WHERE TRUE${filterExtra}`,
    filterParams
  );
  const t = rows[0] || {};
  const impressions = Number(t.impressions) || 0;
  const revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  const rowCount = Number(t.row_count) || 0;
  if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;
  return {
    impressions: Math.round(impressions),
    revenue,
    viewability: impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0,
    rowCount,
    source: 'rollup-site',
  };
}

function mergeSiteOverviewTotals(rollupTotals, coreTotals, selectedSites = []) {
  if (!rollupTotals) return coreTotals || null;
  if (!coreTotals) return rollupTotals || null;
  const sites = (selectedSites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const allSlot = sites.length > 0 && sites.every((s) => /^d\d+\./i.test(s));
  const allRequest = sites.length > 0 && sites.every((s) => !/^d\d+\./i.test(s));
  // Same traffic can be labeled as slot host (rollup) OR request SITE_NAME (core).
  if (allSlot) return { ...rollupTotals, source: 'rollup-site' };
  if (allRequest) return { ...coreTotals, source: 'grain-site' };
  const impressions = (rollupTotals.impressions || 0) + (coreTotals.impressions || 0);
  const revenue = +((rollupTotals.revenue || 0) + (coreTotals.revenue || 0)).toFixed(2);
  const viewableWeight = ((rollupTotals.viewability || 0) / 100) * (rollupTotals.impressions || 0)
    + ((coreTotals.viewability || 0) / 100) * (coreTotals.impressions || 0);
  return {
    impressions: Math.round(impressions),
    revenue,
    viewability: impressions > 0 ? +(viewableWeight / impressions * 100).toFixed(1) : 0,
    rowCount: (rollupTotals.rowCount || 0) + (coreTotals.rowCount || 0),
    source: 'site-merge',
  };
}

/**
 * Site filter must use inventory_core grain — channel/rollups store slot hosts (d1.domain)
 * while GAM Site / catalog hosts are gameN.domain / quizN.domain in inventory_core.
 */
async function fetchInventorySiteOverviewFromGrain(startDate, endDate, opts = {}) {
  const sites = (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!sites.length) return null;
  if (!beginGrainOverview()) {
    logger.warn(
      `Overview site grain skipped — pool busy active=${grainOverviewActive} ${JSON.stringify(poolStats())}`
    );
    return null;
  }
  try {
    const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const countries = (opts.countryNames || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const adUnits = (opts.adUnitNames || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const clientId = await resolveGrainClientId();
    const { GRAIN_JOIN_SQL, grainDomainExprSql } = require('./reportGrainStore');
    const params = [clientId, startDate, endDate];
    params.push(sites);
    let clause = ` AND LOWER(TRIM(COALESCE(ds.name, ''))) = ANY($${params.length}::text[])`;
    if (domains.length) {
      params.push(domains);
      clause += ` AND ${grainDomainExprSql()} = ANY($${params.length}::text[])`;
    }
    if (countries.length) {
      params.push(countries);
      clause += ` AND LOWER(TRIM(COALESCE(dc.name, ''))) = ANY($${params.length}::text[])`;
    }
    if (adUnits.length) {
      params.push(adUnits);
      clause += ` AND LOWER(TRIM(COALESCE(da.name, ''))) = ANY($${params.length}::text[])`;
    }

    const { rows } = await query(
      `SELECT
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue,
         COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)::float8 AS viewable_weight,
         COUNT(*)::int AS row_count
       ${GRAIN_JOIN_SQL}
       WHERE g.client_id = $1::uuid
         AND g.report_date BETWEEN $2::date AND $3::date
         AND g.slice_key = 'inventory_core'
         ${clause}`,
      params,
      { statementTimeoutMs: OVERVIEW_READ_TIMEOUT_MS }
    );
    const t = rows[0] || {};
    const impressions = Number(t.impressions) || 0;
    const revenue = coerceWarehouseRevenue(t.revenue, impressions);
    const viewableWeight = Number(t.viewable_weight) || 0;
    const rowCount = Number(t.row_count) || 0;
    if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;
    return {
      impressions: Math.round(impressions),
      revenue,
      viewability: impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0,
      rowCount,
      source: 'grain-site',
    };
  } finally {
    endGrainOverview();
  }
}

/**
 * Expand site hosts so "gamisco.com" also matches "www.gamisco.com" and vice versa
 * (GAM Site filter often uses the www host).
 */
function expandSiteHostAliases(sites = []) {
  const out = new Set();
  for (const raw of sites || []) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) continue;
    out.add(s);
    if (s.startsWith('www.')) {
      out.add(s.slice(4));
    } else if ((s.match(/\./g) || []).length === 1) {
      // Bare registrable domain only: gamisco.com ↔ www.gamisco.com
      out.add(`www.${s}`);
    }
  }
  return [...out];
}

/** Day count inclusive for a YYYY-MM-DD range. */
function inclusiveDayCount(startDate, endDate) {
  const startMs = new Date(`${startDate}T12:00:00`).getTime();
  const endMs = new Date(`${endDate}T12:00:00`).getTime();
  return Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
}

/**
 * True when rollup_inventory_kpi_daily has rows for every day of the range. An empty site/domain answer from it is then
 * a real "no data" — the raw-grain site scan that used to follow ran 100+ s on this month-sized table and found nothing.
 */
async function inventoryRollupCoversRange(startDate, endDate) {
  try {
    const { rows } = await query(
      `SELECT COUNT(DISTINCT report_date)::int AS n
       FROM rollup_inventory_kpi_daily
       WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date`,
      [requireClientId(), startDate, endDate],
      { statementTimeoutMs: 5000 }
    );
    return (rows?.[0]?.n || 0) >= inclusiveDayCount(startDate, endDate);
  } catch (_) {
    return false;
  }
}

/** Ranges longer than this use rollup_kpi_daily only (fast). inventory_core for ≤ this many days. */
const DASHBOARD_ROLLUP_FIRST_DAYS = Math.max(
  7,
  parseInt(process.env.DASHBOARD_ROLLUP_FIRST_DAYS || '14', 10) || 14
);

/**
 * Reporting: answer short unfiltered Site/Domain reports from the Dashboard rollups before raw grain.
 * OFF by default: the summary totals of that path sum rollup_kpi_daily, which holds two overlapping row
 * sets per day (with and without an app) and reads ~2x the true revenue on some databases. Turn on
 * (REPORTING_ROLLUP_FIRST=true) only after checking the totals against rollup_inventory_kpi_daily.
 */
const REPORTING_ROLLUP_FIRST = process.env.REPORTING_ROLLUP_FIRST === 'true';

/** Reporting Date x Ad Unit from rollup_unit_country_daily (matches raw grain; no raw scan). */
const REPORTING_UNIT_ROLLUP = process.env.REPORTING_UNIT_ROLLUP !== 'false';

/** Reporting Site / App ID / Device x Country from the country-grain rollups (reportGrainStore.js). */
const REPORTING_COUNTRY_ROLLUP = process.env.REPORTING_COUNTRY_ROLLUP !== 'false';

/** Build inventory_core WHERE clause + params (join-free, ID filters). */
function buildInventoryCoreWhere(clientId, startDate, endDate, opts = {}, ids = {}) {
  const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const hasAppsOnly = (opts.apps || []).length > 0
    && !domains.length
    && !(opts.sites || []).length
    && !(opts.adUnitNames || []).length;
  const byApp = hasAppsOnly;

  const params = [clientId, startDate, endDate];
  let whereCore = `g.client_id = $1::uuid AND g.slice_key = '${byApp ? 'app_id' : 'inventory_core'}'`;

  if (domains.length) {
    params.push(domains);
    const domIdx = params.length;
    const idClause = ids.domainIds?.length
      ? (() => {
        params.push(ids.domainIds);
        return `g.domain_id = ANY($${params.length}::int[]) OR `;
      })()
      : '';
    whereCore += ` AND (
      ${idClause}
      EXISTS (
        SELECT 1 FROM dim_ad_unit da
        WHERE da.id = g.ad_unit_id AND da.client_id = g.client_id
          AND LOWER(SPLIT_PART(REGEXP_REPLACE(COALESCE(da.name, ''), '\\s*\\(\\d+\\)\\s*$', ''), '_', 1))
              = ANY($${domIdx}::text[])
      )
      OR EXISTS (
        SELECT 1 FROM dim_site ds
        WHERE ds.id = g.site_id AND ds.client_id = g.client_id
          AND NULLIF(LOWER(SUBSTRING(TRIM(COALESCE(ds.name, '')) FROM '[^.]+\\.[^.]+$')), '')
              = ANY($${domIdx}::text[])
      )
    )`;
  }
  if (ids.siteIds?.length) {
    params.push(ids.siteIds);
    whereCore += ` AND g.site_id = ANY($${params.length}::int[])`;
  }
  if (ids.adUnitIds?.length) {
    params.push(ids.adUnitIds);
    whereCore += ` AND g.ad_unit_id = ANY($${params.length}::int[])`;
  }
  if (ids.countryIds?.length) {
    params.push(ids.countryIds);
    whereCore += ` AND g.country_id = ANY($${params.length}::int[])`;
  }
  if ((opts.apps || []).length) {
    const appFilter = appendExpandedAppFilter(params, whereCore, opts.apps);
    whereCore = appFilter.whereCore;
    if (!appFilter.matched) {
      return {
        params,
        whereRange: `${whereCore} AND FALSE`,
        byApp,
        byAdUnit: Boolean(ids.adUnitIds?.length || (opts.adUnitNames || []).length),
      };
    }
  }

  const whereRange = `${whereCore} AND g.report_date BETWEEN $2::date AND $3::date`;
  // Site/domain breakdown must not surface uncategorized grain (domain_id=0 & site_id=0):
  // those rows are usually app/channel leftovers and render as Domain/Site "—" with large revenue.
  if (!byApp && (
    (opts.sites || []).length
    || (ids.siteIds || []).length
    || opts.groupBySite
    || opts.tableGrain === 'site'
    || opts.tableGrain === 'domain'
  )) {
    return {
      params,
      whereRange: `${whereRange} AND NOT (COALESCE(g.domain_id, 0) = 0 AND COALESCE(g.site_id, 0) = 0)`,
      byApp,
      byAdUnit: Boolean(ids.adUnitIds?.length || (opts.adUnitNames || []).length),
    };
  }
  return { params, whereRange, byApp, byAdUnit: Boolean(ids.adUnitIds?.length || (opts.adUnitNames || []).length) };
}

/**
 * Fast inventory_core table — one grain scan + window rank (no per-day LATERAL).
 * Always returns daily rows (date × domain × site) so Inventory Breakdown spans
 * the full selected range — never collapse onto endDate.
 * Keeps GAM-accurate Site/Domain labels via hydrateGrainIdRows.
 */
async function fetchInventoryCoreTableFast(startDate, endDate, opts = {}) {
  const sites = expandSiteHostAliases(
    (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
  );
  const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const clientId = await resolveGrainClientId();
  // Site/domain breakdown cannot attribute app traffic (domain_id=site_id=0 → "—").
  // Drop apps from this path; app totals belong on the app grain / web∪app overview union.
  let ids = await resolveInventoryFilterIds(clientId, { ...opts, sites, domains, apps: [] });
  let effectiveOpts = { ...opts, sites, domains, apps: [] };
  const soft = softenUnresolvedSiteFilters(effectiveOpts, ids);
  effectiveOpts = soft.opts;
  ids = soft.ids;
  if ((effectiveOpts.sites || []).length && !ids.siteIds.length) return [];
  if ((effectiveOpts.adUnitNames || []).length && !ids.adUnitIds.length) return [];
  if ((effectiveOpts.countryNames || []).length && !ids.countryIds.length) return [];

  const dayCount = inclusiveDayCount(startDate, endDate);
  const tableLimit = Math.max(
    reportingTableLimit(startDate, endDate, opts.tableLimit, opts.exportAll),
    dayCount * ((effectiveOpts.sites || []).length ? Math.max(effectiveOpts.sites.length, 8) : 40),
    500
  );
  const { params, whereRange, byApp, byAdUnit } = buildInventoryCoreWhere(
    clientId, startDate, endDate, effectiveOpts, ids
  );

  // When filtering a handful of sites, return every day×site (no top-N truncation).
  const siteFilterCount = (effectiveOpts.sites || []).length;
  const byCountry = Boolean(effectiveOpts.groupByCountry || (effectiveOpts.countryNames || []).length || ids.countryIds?.length);
  const byDevice = Boolean(effectiveOpts.groupByDevice);
  // Country breakdowns: never apply per-day top-N — that kept only US/India.
  const fullCountryTable = byCountry;
  const countryPrimary = byCountry
    && !byApp
    && !byAdUnit
    && !siteFilterCount
    && !(effectiveOpts.domains || []).length
    && !(effectiveOpts.groupBySite)
    && (effectiveOpts.tableGrain === 'country' || (!effectiveOpts.tableGrain && !effectiveOpts.groupBySite && !effectiveOpts.groupByApp));
  // Export (opts.exportAll): no per-day top-N and no 20k/100k ceiling; every grouped row up to the export limit.
  const perDay = opts.exportAll
    ? tableLimit
    : fullCountryTable
      ? Math.max(250, Math.min(500, Math.ceil(tableLimit / Math.max(1, dayCount))))
      : siteFilterCount > 0 && siteFilterCount <= 50
        ? Math.max(siteFilterCount + 2, 10)
        // Every site/day row (a day has several hundred): the old top-150 per day dropped the long tail, so the
        // table listed fewer records and less revenue than the data holds.
        : 2000;
  const countryRowCap = opts.exportAll
    ? tableLimit
    : fullCountryTable
      ? Math.min(100000, Math.max(tableLimit, dayCount * 1000, 25000))
      : (siteFilterCount > 0 && siteFilterCount <= 50
        ? Math.min(20000, Math.max(tableLimit, dayCount * perDay))
        : 50000);
  const outerLimit = countryRowCap;

  let groupCols;
  let selectIds;
  if (countryPrimary) {
    groupCols = [`g.report_date`];
    selectIds = [
      `g.report_date`,
      `0 AS domain_id`, `0 AS site_id`, `0 AS ad_unit_id`, `'' AS app_id`,
    ];
  } else if (byApp) {
    groupCols = [`g.report_date`, `COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '')`];
    selectIds = [
      `g.report_date`,
      `COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '') AS app_id`,
      `0 AS domain_id`, `0 AS site_id`, `0 AS ad_unit_id`,
    ];
  } else {
    groupCols = [`g.report_date`, `g.domain_id`, `g.site_id`];
    selectIds = [`g.report_date`, `g.domain_id`, `g.site_id`];
    if (byAdUnit) {
      groupCols.push(`g.ad_unit_id`);
      selectIds.push(`g.ad_unit_id`);
    } else {
      selectIds.push(`0 AS ad_unit_id`);
    }
    selectIds.push(`'' AS app_id`);
  }
  if (byCountry) {
    groupCols.push(`g.country_id`);
    selectIds.push(`g.country_id`);
  } else {
    selectIds.push(`0 AS country_id`);
  }
  if (byDevice) {
    groupCols.push(`g.device_id`);
    selectIds.push(`g.device_id`);
  } else {
    selectIds.push(`0 AS device_id`);
  }

  const tableParams = fullCountryTable
    ? [...params, outerLimit]
    : [...params, perDay, outerLimit];
  const perDayIdx = fullCountryTable ? -1 : tableParams.length - 1;
  const limitIdx = tableParams.length;

  const { rows } = await query(
    fullCountryTable
      ? `SELECT
           to_char(agg.report_date, 'YYYY-MM-DD') AS report_date,
           agg.domain_id, agg.site_id, agg.ad_unit_id,
           agg.country_id, agg.device_id, agg.app_id,
           agg.impression, agg.revenue_raw, agg.viewable_raw,
           agg.clicks, agg.unfilled, agg.currency
         FROM (
           SELECT
             ${selectIds.join(',\n             ')},
             COALESCE(SUM(g.impressions), 0)::float8 AS impression,
             COALESCE(SUM(g.revenue), 0)::float8 AS revenue_raw,
             CASE WHEN COALESCE(SUM(g.impressions), 0) > 0
               THEN COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)
                    / COALESCE(SUM(g.impressions), 0)
               ELSE 0
             END AS viewable_raw,
             COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
             SUM(g.unfilled)::float8 AS unfilled,
             COALESCE(MAX(g.currency), 'USD') AS currency
           FROM report_grain g
           WHERE ${whereRange}
           GROUP BY ${groupCols.join(', ')}
           HAVING COALESCE(SUM(g.impressions), 0) > 0 OR COALESCE(SUM(g.revenue), 0) > 0
         ) agg
         ORDER BY agg.report_date ASC, agg.revenue_raw DESC, agg.impression DESC
         LIMIT $${limitIdx}`
      : `WITH agg AS (
       SELECT
         ${selectIds.join(',\n         ')},
         COALESCE(SUM(g.impressions), 0)::float8 AS impression,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue_raw,
         CASE WHEN COALESCE(SUM(g.impressions), 0) > 0
           THEN COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)
                / COALESCE(SUM(g.impressions), 0)
           ELSE 0
         END AS viewable_raw,
         COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
         SUM(g.unfilled)::float8 AS unfilled,
         COALESCE(MAX(g.currency), 'USD') AS currency
       FROM report_grain g
       WHERE ${whereRange}
       GROUP BY ${groupCols.join(', ')}
       HAVING COALESCE(SUM(g.impressions), 0) > 0 OR COALESCE(SUM(g.revenue), 0) > 0
     ),
     ranked AS (
       SELECT
         agg.*,
         ROW_NUMBER() OVER (
           PARTITION BY agg.report_date
           ORDER BY agg.revenue_raw DESC, agg.impression DESC
         ) AS day_rank
       FROM agg
     )
     SELECT
       to_char(ranked.report_date, 'YYYY-MM-DD') AS report_date,
       ranked.domain_id, ranked.site_id, ranked.ad_unit_id,
       ranked.country_id, ranked.device_id, ranked.app_id,
       ranked.impression, ranked.revenue_raw, ranked.viewable_raw,
       ranked.clicks, ranked.unfilled, ranked.currency
     FROM ranked
     WHERE ranked.day_rank <= $${perDayIdx}
     ORDER BY ranked.report_date ASC, ranked.revenue_raw DESC, ranked.impression DESC
     LIMIT $${limitIdx}`,
    tableParams
  );
  return hydrateGrainIdRows(rows || []);
}

/**
 * Inventory Breakdown from inventory_core (GAM Site grain) — join-free ID path.
 * Optional domain / site / ad-unit / country filters.
 */
async function fetchInventoryCoreDashboardBundle(startDate, endDate, opts = {}) {
  const t0 = Date.now();
  const sites = expandSiteHostAliases(
    (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
  );
  const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const clientId = await resolveGrainClientId();
  // Same as table path: site/domain bundle must not pull app leftovers as "—" rows.
  let ids = await resolveInventoryFilterIds(clientId, { ...opts, sites, domains, apps: [] });
  let effectiveOpts = { ...opts, sites, domains, apps: [] };
  const soft = softenUnresolvedSiteFilters(effectiveOpts, ids);
  effectiveOpts = soft.opts;
  ids = soft.ids;

  if ((effectiveOpts.sites || []).length && !ids.siteIds.length) return null;
  if ((effectiveOpts.adUnitNames || []).length && !ids.adUnitIds.length) return null;
  if ((effectiveOpts.countryNames || []).length && !ids.countryIds.length) return null;

  const { params, whereRange } = buildInventoryCoreWhere(
    clientId, startDate, endDate, effectiveOpts, ids
  );
  const dayCount = inclusiveDayCount(startDate, endDate);

  // Totals + daily trend in ONE pass over report_grain (GROUPING SETS): the per-day rows are the
  // trend and the empty grouping set is the grand total. Was two separate scans of the same rows.
  const [totalsTrendRes, tableRows] = await Promise.all([
    query(
      `SELECT
         to_char(g.report_date, 'YYYY-MM-DD') AS date,
         GROUPING(g.report_date)::int AS is_total,
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue,
         COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)::float8 AS viewable_weight,
         COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
         COUNT(*)::int AS row_count
       FROM report_grain g
       WHERE ${whereRange}
       GROUP BY GROUPING SETS ((g.report_date), ())`,
      params
    ),
    fetchInventoryCoreTableFast(startDate, endDate, effectiveOpts),
  ]);

  const totalsTrendRows = totalsTrendRes.rows || [];
  const t = totalsTrendRows.find((r) => Number(r.is_total) === 1) || {};
  const trendRes = {
    rows: totalsTrendRows
      .filter((r) => Number(r.is_total) !== 1)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .map((r) => ({ date: r.date, earning: r.revenue, impressions: r.impressions })),
  };
  const impressions = Number(t.impressions) || 0;
  const revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  const clicks = Number(t.clicks) || 0;
  const grainCount = Number(t.row_count) || 0;
  if ((!grainCount || (impressions <= 0 && revenue <= 0)) && !tableRows.length) return null;

  const trend = (trendRes.rows || []).map((r) => {
    const imps = Math.round(Number(r.impressions) || 0);
    return {
      date: r.date,
      earning: coerceWarehouseRevenue(r.earning, imps),
      impressions: imps,
    };
  });
  const summaryImpressions = Math.round(impressions);
  const summaryRevenue = +Number(revenue).toFixed(2);
  const summaryClicks = Math.round(clicks);
  const summaryViewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;

  logger.info(
    `inventory_core id-fast ${startDate}..${endDate}`
    + ` grain≈${grainCount} table=${tableRows.length} days=${dayCount} in ${Date.now() - t0}ms`
  );

  return {
    summary: {
      totalEarning: summaryRevenue,
      totalEarningChange: 0,
      selectRange: summaryRevenue,
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: summaryImpressions,
      pageViewsChange: 0,
      impressions: summaryImpressions,
      impressionsChange: 0,
      clicks: summaryClicks,
      clicksChange: 0,
      ctr: summaryImpressions > 0 ? +((summaryClicks / summaryImpressions) * 100).toFixed(4) : 0,
      revenue: summaryRevenue,
      revenueChange: 0,
      ecpm: summaryImpressions > 0 ? +((summaryRevenue / summaryImpressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability: summaryViewability,
      viewabilityChange: 0,
      totalDomains: countAppAndWebsiteDomainsFromRows(tableRows),
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated: grainCount > tableRows.length,
      allRows: !!(opts.reportingFast || opts.skipCharts) && grainCount <= tableRows.length,
      compact: true,
    },
    grainCount,
    source: 'grain-inventory-core',
  };
}

/**
 * Site (+ optional domain / country / ad unit) table/trend from inventory_core.
 * Fair per-day sampling so 30d / 3m / 12m ranges keep every day in the table
 * (plain ORDER BY date DESC LIMIT would collapse to recent/today only).
 */
async function fetchInventorySiteDashboardBundle(startDate, endDate, opts = {}) {
  const sites = (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!sites.length) return null;
  return fetchInventoryCoreDashboardBundle(startDate, endDate, opts);
}

/**
 * Fast overview KPIs: SUM in SQL instead of loading 100k+ detail rows into Node.
 * Optional inventory opts (domains/sites/apps) keep domain-user overview as fast as admin.
 * Returns null when no lean rows exist for the range.
 */
async function fetchLeanOverviewTotalsFromDB(startDate, endDate, opts = {}) {
  let clientKey = 'x';
  try { clientKey = getClientId() || 'x'; } catch (_) { /* no tenant yet */ }
  const flightKey = [
    'lean-overview',
    clientKey,
    startDate,
    endDate,
    (opts.domains || []).join(','),
    (opts.sites || []).join(','),
    (opts.apps || []).join(','),
    (opts.adUnitNames || []).join(','),
    opts.webInventoryOr ? 'or' : 'and',
  ].join('|');
  return singleflight(flightKey, () => fetchLeanOverviewTotalsFromDBInner(startDate, endDate, opts));
}

async function fetchLeanOverviewTotalsFromDBInner(startDate, endDate, opts = {}) {
  const hasWeb = (opts.domains?.length || 0)
    || (opts.sites?.length || 0)
    || (opts.adUnitNames?.length || 0);
  const hasApp = (opts.apps?.length || 0) > 0;
  const siteKind = classifySiteHostSelection(opts.sites);

  // App-only: prefer app rollups (populated from app_id grain); grain is timed fallback.
  if (hasApp && !hasWeb) {
    const appTotals = await fetchAppSliceOverviewFromGrain(startDate, endDate, opts);
    if (appTotals) return appTotals;
  }

  // Domains + sites (assignment OR request with webInventoryOr): never return
  // site-only totals — that undercounts domain-level revenue vs dashboard union.
  // Fall through to web∪app / domain paths below.
  const webOrSites = Boolean(opts.webInventoryOr)
    || (((opts.domains || []).length > 0) && ((opts.sites || []).length > 0));

  // Site-only filter: grain SITE_NAME for request hosts; rollups for d1.* slot hosts.
  if (!webOrSites && (opts.sites || []).length) {
    const siteTotals = await fetchInventorySiteOverviewFromGrain(startDate, endDate, opts);
    if (siteKind === 'request') {
      if (siteTotals) return siteTotals;
    } else {
      const rollupSiteTotals = await fetchRollupSiteOverview(startDate, endDate, opts);
      const merged = mergeSiteOverviewTotals(rollupSiteTotals, siteTotals, opts.sites);
      if (merged) return merged;
    }
  }

  // Domains ∪ sites (OR): do NOT sum domain grain + site grain separately —
  // overlapping hosts would double-count. Fall through to rollup/grain with
  // webInventoryOr so SQL uses a single (domain OR site) predicate.

  // Web + app assignment: OR semantics — two fast SUMs in parallel (never AND).
  if (hasWeb && hasApp) {
    const webOpts = webOrSites
      ? { ...opts, apps: [], webInventoryOr: true }
      : { ...opts, apps: [] };
    const [web, app] = await Promise.all([
      // Avoid re-entering site-only early return: clear apps; keep domains/sites for OR.
      fetchLeanOverviewTotalsFromDBInner(startDate, endDate, webOpts),
      fetchLeanOverviewTotalsFromDBInner(startDate, endDate, {
        ...opts,
        domains: [],
        sites: [],
        adUnitNames: [],
        webInventoryOr: false,
      }),
    ]);
    if (!web && !app) return null;
    const impressions = (web?.impressions || 0) + (app?.impressions || 0);
    const revenue = +(((web?.revenue || 0) + (app?.revenue || 0))).toFixed(2);
    const viewableWeight = ((web?.viewability || 0) / 100) * (web?.impressions || 0)
      + ((app?.viewability || 0) / 100) * (app?.impressions || 0);
    const rowCount = (web?.rowCount || 0) + (app?.rowCount || 0);
    if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;
    return {
      impressions: Math.round(impressions),
      revenue,
      viewability: impressions > 0 ? +((viewableWeight / impressions) * 100).toFixed(1) : 0,
      rowCount,
      source: web?.source === 'rollup' || app?.source === 'rollup' ? 'rollup' : 'grain',
    };
  }

  // Network-wide overview (admin, no inventory filters) — rollup_network_daily.
  if (!hasWeb && !hasApp && siteKind !== 'request') {
    try {
      const { fetchNetworkTotalsFromDB } = require('./networkRollupStore');
      const net = await fetchNetworkTotalsFromDB(startDate, endDate);
      const impressions = Number(net.impressions) || 0;
      const revenue = coerceWarehouseRevenue(net.revenue, impressions);
      const viewableWeight = Number(net.viewable_weight) || 0;
      const rowCount = Number(net.day_count) || 0;
      if (rowCount > 0 && (impressions > 0 || revenue > 0)) {
        const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
        return {
          impressions: Math.round(impressions),
          revenue,
          viewability,
          rowCount,
          source: 'network_rollup',
        };
      }
    } catch (e) {
      logger.warn('Overview network rollup read failed, falling back:', e.message);
    }
  }

  // Prefer typed rollups (fast). Fall back to grain JSONB scan if rollups empty.
  if (siteKind !== 'request') {
    try {
      const filterParams = [startDate, endDate];
      let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
      filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, opts);
      const { rows } = await query(
        `SELECT
         COALESCE(SUM(impressions), 0)::float8 AS impressions,
         COALESCE(SUM(revenue), 0)::float8 AS revenue,
         COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
         COALESCE(SUM(grain_count), 0)::int AS row_count
       FROM rollup_kpi_daily
       WHERE TRUE${filterExtra}`,
        filterParams,
        { statementTimeoutMs: OVERVIEW_READ_TIMEOUT_MS }
      );
      const t = rows[0] || {};
      const impressions = Number(t.impressions) || 0;
      const revenue = coerceWarehouseRevenue(t.revenue, impressions);
      const viewableWeight = Number(t.viewable_weight) || 0;
      const rowCount = Number(t.row_count) || 0;
      if (rowCount > 0 && (impressions > 0 || revenue > 0)) {
        const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
        return {
          impressions: Math.round(impressions),
          revenue,
          viewability,
          rowCount,
          source: 'rollup',
        };
      }
    } catch (e) {
      logger.warn('Overview rollup read failed, falling back to grain:', e.message);
      // Lock / timeout under load — do not pile grain scans on a saturated pool.
      if (/lock timeout|statement timeout|canceling statement/i.test(e.message) || isPoolSaturated()) {
        return null;
      }
    }
  }

  if (isPoolSaturated() || !beginGrainOverview()) {
    logger.warn(
      `Overview grain fallback skipped — pool busy ${JSON.stringify(poolStats())}`
    );
    return null;
  }
  try {
    const leanRows = await fetchLeanRowsFromDB(startDate, endDate, { ...opts, kpiSliceOnly: true });
    if (!leanRows.length) return null;

    let impressions = 0;
    let revenue = 0;
    let viewableWeight = 0;
    let clicks = 0;
    for (const r of leanRows) {
      impressions += Number(r.impression) || 0;
      revenue += Number(r.revenue) || 0;
      clicks += Number(r.clicks) || 0;
      viewableWeight += ((Number(r.viewableRate) || 0) / 100) * (Number(r.impression) || 0);
    }
    const rowCount = leanRows.length;
    if (!rowCount || (impressions <= 0 && revenue <= 0)) return null;

    const viewability = impressions > 0 ? +(viewableWeight / impressions * 100).toFixed(1) : 0;
    return {
      impressions: Math.round(impressions),
      revenue: +Number(revenue).toFixed(2),
      clicks: Math.round(clicks),
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      viewability,
      rowCount,
      source: 'grain',
    };
  } finally {
    endGrainOverview();
  }
}

/** Shared metric SQL fragments for lean dashboard aggregates on rollup / legacy JSONB tables. */
function leanMetricSql() {
  const impressionExpr = `COALESCE(
    NULLIF(metrics->>'TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS','')::double precision,
    NULLIF(metrics->>'impression','')::double precision,
    0
  )`;
  const { revenueExpr } = leanRevenueSqlFragments();
  const viewableRawExpr = `COALESCE(
    NULLIF(metrics->>'TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE','')::double precision,
    NULLIF(metrics->>'viewableRate','')::double precision,
    NULLIF(metrics->>'total_active_view_viewable_impressions_rate','')::double precision,
    0
  )`;
  const viewablePctExpr = `CASE
    WHEN ${viewableRawExpr} > 0 AND ${viewableRawExpr} <= 1 THEN ${viewableRawExpr} * 100.0
    ELSE ${viewableRawExpr}
  END`;
  const clickExpr = `COALESCE(
    NULLIF(metrics->>'TOTAL_LINE_ITEM_LEVEL_CLICKS','')::double precision,
    NULLIF(metrics->>'clicks','')::double precision,
    NULLIF(metrics->>'total_line_item_level_clicks','')::double precision,
    0
  )`;
  // Prefer typed inv_* columns (rollups). Optional dimensions JSONB only when present
  // (legacy report_daily / report_full_* — not typed report_grain).
  const domainExpr = `COALESCE(NULLIF(inv_domain,''), '')`;
  const siteExpr = `COALESCE(NULLIF(inv_site,''), '')`;
  const adUnitExpr = `COALESCE(NULLIF(inv_ad_unit,''), '')`;
  const appExpr = `COALESCE(NULLIF(inv_app,''), '')`;
  const countryExpr = `''`;
  const deviceExpr = `''`;
  return {
    impressionExpr,
    revenueExpr,
    viewablePctExpr,
    clickExpr,
    domainExpr,
    siteExpr,
    adUnitExpr,
    appExpr,
    countryExpr,
    deviceExpr,
  };
}

/**
 * Rebuild dashboard rollups for the given dates from lean grain tables.
 * Collapses country×device so request-time scans stay small.
 */
async function rebuildRollupsForDates(dates, syncType = 'rollup') {
  return rebuildRollupsFromGrain(dates, syncType);
}

/** One-shot: rebuild rollups for lean dates not yet covered (post-deploy warm). */
let rollupBackfillRunning = false;
async function backfillAllRollups(syncType = 'rollup-backfill') {
  // Only the last ROLLUP_BACKFILL_DAYS (default 45): a full-history scan took ~15 min per network.
  // One scan at a time: concurrent/restart-stacked scans of report_grain hold the table busy
  // and block rollup DDL + dashboard queries for minutes.
  if (rollupBackfillRunning) return 0;
  rollupBackfillRunning = true;
  try {
    // Per-day probes (index on client_id, report_date) instead of an anti-join over every grain row.
    const { rows } = await query(`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS d
      FROM generate_series(CURRENT_DATE - $2::int, CURRENT_DATE, '1 day'::interval) AS d(day)
      -- One index probe per day (a plain EXISTS became a hash semi-join over the whole window).
      CROSS JOIN LATERAL (
        SELECT 1 FROM report_grain g
        WHERE g.client_id = $1::uuid AND g.report_date = d.day::date
        LIMIT 1
      ) has_grain
      WHERE NOT EXISTS (
          SELECT 1 FROM rollup_kpi_daily r
          WHERE r.client_id = $1::uuid AND r.report_date = d.day::date
        )
      ORDER BY 1
    `, [requireClientId(), parseInt(process.env.ROLLUP_BACKFILL_DAYS || '45', 10) || 45]);
    const dates = rows.map((r) => r.d).filter(Boolean);
    if (!dates.length) {
      logger.info(`[${syncType}] Rollups already up to date`);
      return 0;
    }
    logger.info(`[${syncType}] Backfilling rollups for ${dates.length} missing day(s)…`);
    const n = await rebuildRollupsForDates(dates, syncType);
    try {
      const { rebuildNetworkRollupsFromGrain } = require('./networkRollupStore');
      await rebuildNetworkRollupsFromGrain(dates, syncType);
    } catch (e) {
      logger.warn(`[${syncType}] network rollup backfill skipped:`, e.message);
    }
    return n;
  } catch (e) {
    logger.warn(`[${syncType}] backfill skipped:`, e.message);
    return 0;
  } finally {
    rollupBackfillRunning = false;
  }
}

function appendRollupInventoryFilters(params, extra, opts = {}) {
  const { sanitizeInventoryFilters, MAX_INVENTORY_FILTER_VALUES } = require('../utils/inventoryFilters');
  const safeOpts = sanitizeInventoryFilters({
    domain: opts.domains,
    site: opts.sites,
    domainName: opts.adUnitNames,
    domainId: opts.apps,
  });
  const adUnitNames = (safeOpts.domainName || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const adUnitPatterns = (opts.adUnitPatterns || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean)
    .slice(0, MAX_INVENTORY_FILTER_VALUES);
  const domains = (safeOpts.domain || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const sites = (safeOpts.site || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const apps = (safeOpts.domainId || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);

  // GAM-style: Domain × Site is an intersection (AND). Loose LIKE is opt-in only.
  const exact = opts.skipAdUnitLike !== false;
  const domainExpr = rollupInvDomainExprSql();
  const siteExpr = `LOWER(TRIM(COALESCE(inv_site, '')))`;

  // Always scope rollups to the active GAM network — never sum another network's rows.
  params.push(requireClientId());
  let clause = `${extra || ''} AND client_id = $${params.length}::uuid`;
  if (adUnitNames.length) {
    params.push(adUnitNames);
    clause += ` AND LOWER(inv_ad_unit) = ANY($${params.length}::text[])`;
  }
  const webParts = [];
  if (domains.length) {
    params.push(domains);
    const i = params.length;
    webParts.push(exact
      ? `(${domainExpr} = ANY($${i}::text[]))`
      : `(
      ${domainExpr} = ANY($${i}::text[])
      OR LOWER(inv_ad_unit) LIKE ANY(ARRAY(SELECT '%' || d || '%' FROM unnest($${i}::text[]) AS d))
    )`);
  }
  if (sites.length) {
    params.push(sites);
    const i = params.length;
    // Exact site host match (GAM Site filter). Do NOT LIKE '%domain%' — that equals domain-wide.
    webParts.push(exact
      ? `(${siteExpr} = ANY($${i}::text[]))`
      : `(
      ${siteExpr} = ANY($${i}::text[])
      OR LOWER(inv_ad_unit) LIKE ANY(ARRAY(SELECT '%' || s || '%' FROM unnest($${i}::text[]) AS s))
    )`);
  }
  if (webParts.length === 1) {
    clause += ` AND ${webParts[0]}`;
  } else if (webParts.length > 1) {
    // Default AND = Domain ∩ Site (GAM). OR only when scoped assignment opts in.
    clause += opts.webInventoryOr
      ? ` AND (${webParts.join(' OR ')})`
      : ` AND ${webParts[0]} AND ${webParts[1]}`;
  }
  if (apps.length) {
    const appOnly = !domains.length && !sites.length && !adUnitNames.length;
    if (appOnly) {
      // Dedicated app_id rollup rows: empty web dims + inv_app set.
      // Keep predicates index-friendly (matches idx_rollup_kpi_app_only).
      const expanded = expandedAppFilterValues(apps);
      if (expanded.length) {
        params.push(expanded);
        clause += ` AND LOWER(inv_app) = ANY($${params.length}::text[])
          AND inv_domain = ''
          AND inv_site = ''
          AND inv_ad_unit = ''
          AND inv_app <> ''`;
      }
    } else {
      clause += sqlAppMatchClause(params, apps, 'LOWER(inv_app)', 'LOWER(inv_ad_unit)');
    }
  }
  if (!domains.length && !sites.length && !adUnitNames.length && !apps.length && adUnitPatterns.length) {
    params.push(adUnitPatterns);
    clause += ` AND LOWER(inv_ad_unit) LIKE ANY($${params.length}::text[])`;
  }
  return clause;
}

function hasRollupInventoryOpts(opts = {}) {
  return Boolean(
    (opts.domains && opts.domains.length)
    || (opts.sites && opts.sites.length)
    || (opts.adUnitNames && opts.adUnitNames.length)
    || (opts.apps && opts.apps.length)
    || (opts.adUnitPatterns && opts.adUnitPatterns.length)
    || (opts.countryNames && opts.countryNames.length)
  );
}

function appendLeanInventoryFilters(params, extra, opts = {}) {
  const { sanitizeInventoryFilters, MAX_INVENTORY_FILTER_VALUES } = require('../utils/inventoryFilters');
  const safeOpts = sanitizeInventoryFilters({
    domain: opts.domains,
    site: opts.sites,
    domainName: opts.adUnitNames,
    domainId: opts.apps,
  });
  const adUnitNames = (safeOpts.domainName || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const adUnitPatterns = (opts.adUnitPatterns || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean)
    .slice(0, MAX_INVENTORY_FILTER_VALUES);
  const domains = (safeOpts.domain || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const sites = (safeOpts.site || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const apps = (safeOpts.domainId || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  const countryNames = (opts.countryNames || [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);

  const adUnitExpr = `LOWER(COALESCE(NULLIF(inv_ad_unit,''), dimensions->>'AD_UNIT_NAME', dimensions->>'ad_unit_name', dimensions->>'site', ''))`;
  const domainExpr = `LOWER(COALESCE(NULLIF(inv_domain,''), dimensions->>'domainName', dimensions->>'domain', dimensions->>'DOMAIN', ''))`;
  const siteExpr = `LOWER(COALESCE(NULLIF(inv_site,''), dimensions->>'siteUrl', dimensions->>'gamSite', dimensions->>'siteName', dimensions->>'URL_NAME', dimensions->>'SITE_NAME', ''))`;
  const appExpr = `LOWER(COALESCE(NULLIF(inv_app,''), dimensions->>'appPackage', dimensions->>'appId', dimensions->>'MOBILE_APP_NAME', dimensions->>'mobile_app_name', dimensions->>'MOBILE_APP_RESOLVED_ID', ''))`;
  const exact = opts.skipAdUnitLike !== false;

  let clause = extra || '';
  if (adUnitNames.length) {
    params.push(adUnitNames);
    clause += ` AND ${adUnitExpr} = ANY($${params.length}::text[])`;
  }
  const webParts = [];
  if (domains.length) {
    params.push(domains);
    const i = params.length;
    webParts.push(exact
      ? `(${domainExpr} = ANY($${i}::text[]))`
      : `(
      ${domainExpr} = ANY($${i}::text[])
      OR ${adUnitExpr} LIKE ANY(ARRAY(SELECT '%' || d || '%' FROM unnest($${i}::text[]) AS d))
    )`);
  }
  if (sites.length) {
    params.push(sites);
    const i = params.length;
    webParts.push(exact
      ? `(${siteExpr} = ANY($${i}::text[]))`
      : `(
      ${siteExpr} = ANY($${i}::text[])
      OR ${adUnitExpr} LIKE ANY(ARRAY(SELECT '%' || s || '%' FROM unnest($${i}::text[]) AS s))
    )`);
  }
  if (webParts.length === 1) {
    clause += ` AND ${webParts[0]}`;
  } else if (webParts.length > 1) {
    clause += opts.webInventoryOr
      ? ` AND (${webParts.join(' OR ')})`
      : ` AND ${webParts[0]} AND ${webParts[1]}`;
  }
  if (apps.length) {
    clause += sqlAppMatchClause(params, apps, appExpr, adUnitExpr);
  }
  if (!domains.length && !sites.length && !adUnitNames.length && !apps.length && adUnitPatterns.length) {
    params.push(adUnitPatterns);
    clause += ` AND ${adUnitExpr} LIKE ANY($${params.length}::text[])`;
  }
  if (countryNames.length) {
    params.push(countryNames);
    // Legacy JSONB warehouses only (report_full_*). Typed grain uses appendGrainInventoryFilters + dim_country.
    clause += ` AND LOWER(TRIM(COALESCE(
      dimensions->>'COUNTRY_NAME',
      dimensions->>'country_name',
      dimensions->>'country',
      ''
    ))) = ANY($${params.length}::text[])`;
  }
  return clause;
}

function friendlyDeviceBucket(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (/tablet|ipad/.test(s)) return 'Tablet';
  if (/smart.?phone|mobile|phone|feature.?phone|android|ios/.test(s)) return 'Mobile';
  if (/desktop|laptop|computer|pc|macintosh|windows/.test(s)) return 'Laptop';
  if (/connected.?tv|smart.?tv|set.?top|tv/.test(s)) return 'TV';
  return String(raw).trim();
}

/** Dashboard table grain: domain+site by default; finer when inventory filters are active. */
function resolveTableRollupGroup(opts = {}) {
  // Ad unit filter → finest grain (date × domain × site × ad unit).
  if (opts.adUnitNames?.length) return 'ad_unit';
  // App-only → app grain.
  if (opts.apps?.length && !opts.domains?.length && !opts.sites?.length) return 'app';
  // Site filter, explicit groupBySite, or default inventory table → date × domain × site.
  if (opts.sites?.length || opts.groupBySite || opts.tableGrain === 'site') return 'site';
  // Domain-only when explicitly requested.
  if (opts.tableGrain === 'domain') return 'domain';
  // Default: include site so Domain + Site columns both populate.
  return 'site';
}

/** True when Reporting (or filters) need country / device kept in table rows. */
function wantsGeoTableDims(opts = {}) {
  return Boolean(
    opts.groupByCountry
    || opts.groupByDevice
    || (opts.countryNames && opts.countryNames.length)
  );
}

/** Map rollup/grain aggregate row → dashboard table row shape (revenue already in dollars). */
function mapDomainTableRow(r) {
  const impression = Math.round(Number(r.impression) || 0);
  const revenue = coerceWarehouseRevenue(r.revenue_raw, impression);
  const clicks = Math.round(Number(r.clicks) || 0);
  let viewableRate = Number(r.viewable_raw) || 0;
  if (viewableRate > 0 && viewableRate <= 1) viewableRate = +(viewableRate * 100).toFixed(2);
  else viewableRate = +Number(viewableRate || 0).toFixed(2);
  const adUnit = r.ad_unit || '';
  const fromUnit = domainFromAdUnit(adUnit);
  const siteUrl = String(r.site_url || '').trim().toLowerCase();
  // Prefer SQL domain (site-root → ad-unit → dim); fall back to ad-unit root.
  const domainName = String(r.domain_name || fromUnit || '').trim().toLowerCase();
  const appId = r.app_id || '';
  const country = r.country || '';
  const device = r.device || '';
  const ecpm = impression > 0 && revenue > 0 ? +((revenue / impression) * 1000).toFixed(2) : 0;

  const metrics = {
    total_line_item_level_impressions: impression,
    total_line_item_level_clicks: clicks,
    total_line_item_level_all_revenue: revenue,
    total_line_item_level_cpm_and_cpc_revenue: revenue,
    total_line_item_level_ctr: impression > 0 && clicks > 0 ? +((clicks / impression) * 100).toFixed(4) : 0,
    total_line_item_level_without_cpd_average_ecpm: ecpm,
    total_active_view_viewable_impressions_rate: viewableRate,
  };

  // Extended warehouse metrics (Ad Exchange / Ad Server / AdSense) from JSONB sums.
  const ext = r.ext_metrics && typeof r.ext_metrics === 'object' ? r.ext_metrics : {};
  for (const [k, v] of Object.entries(ext)) {
    if (v == null || v === '') continue;
    const id = String(k).toLowerCase();
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    metrics[id] = n;
  }
  // Also accept flat m_* columns from SQL SELECT aliases.
  for (const [k, v] of Object.entries(r)) {
    if (!k.startsWith('m_') || v == null || v === '') continue;
    const id = k.slice(2);
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (metrics[id] == null) metrics[id] = n;
  }

  // Total fill rate = impressions / (impressions + unfilled), from summed grain counts.
  // r.unfilled is NULL/undefined when the rows were never synced with that metric: leave fill
  // rate unset then (an assumed 0 unfilled would show a false 100%).
  const hasUnfilled = r.unfilled != null && r.unfilled !== '' && Number.isFinite(Number(r.unfilled));
  const unfilled = hasUnfilled ? Number(r.unfilled) : 0;
  if (hasUnfilled && metrics.total_inventory_level_unfilled_impressions == null) {
    metrics.total_inventory_level_unfilled_impressions = unfilled;
  }
  if (hasUnfilled && metrics.total_fill_rate == null && impression + unfilled > 0) {
    metrics.total_fill_rate = +((impression / (impression + unfilled)) * 100).toFixed(2);
  }

  // Recompute rate metrics from summed AdX counts when possible.
  const adxImp = Number(metrics.ad_exchange_line_item_level_impressions) || 0;
  const adxClicks = Number(metrics.ad_exchange_line_item_level_clicks) || 0;
  const adxRev = Number(metrics.ad_exchange_line_item_level_revenue) || 0;
  if (adxImp > 0) {
    metrics.ad_exchange_line_item_level_ctr = +((adxClicks / adxImp) * 100).toFixed(4);
    if (adxRev > 0) {
      metrics.ad_exchange_line_item_level_average_ecpm = +((adxRev / adxImp) * 1000).toFixed(4);
    }
  }

  return {
    date: r.report_date,
    report_date: r.report_date,
    country,
    device,
    COUNTRY_NAME: country,
    DEVICE_CATEGORY_NAME: device,
    // Keep ad-unit off `site` so Site column shows real SITE_NAME hosts.
    site: siteUrl || '',
    AD_UNIT_NAME: adUnit,
    ad_unit_name: adUnit,
    domainName: domainName || '',
    domain: domainName || '',
    gamDomain: domainName || '',
    siteUrl: siteUrl || '',
    gamSite: siteUrl || '',
    siteName: siteUrl || '',
    appId: appId || '',
    appPackage: appId || '',
    impression,
    revenue,
    revenueDollars: true,
    clicks,
    ctr: impression > 0 && clicks > 0 ? +((clicks / impression) * 100).toFixed(4) : 0,
    viewableRate,
    ecpm,
    ...(hasUnfilled ? { unfilled } : {}),
    ...(metrics.total_fill_rate != null ? { fillRate: metrics.total_fill_rate } : {}),
    currency: r.currency || 'USD',
    metrics,
  };
}

/** SQL fragments: SUM each extended metric key from report_grain.metrics JSONB. */
function grainExtendedMetricSumSql(alias = 'g') {
  const keys = EXTENDED_GRAIN_METRICS || [];
  if (!keys.length) return 'NULL::jsonb AS ext_metrics';
  // jsonb_build_object allows at most 100 args (50 key/value pairs). Chunk + merge.
  const chunks = [];
  for (let i = 0; i < keys.length; i += 40) {
    const slice = keys.slice(i, i + 40);
    const pairs = slice.map((api) => (
      `'${api}', COALESCE(SUM(NULLIF(${alias}.metrics->>'${api}','')::double precision), 0)`
    ));
    chunks.push(`jsonb_build_object(${pairs.join(', ')})`);
  }
  return `jsonb_strip_nulls(${chunks.join(' || ')}) AS ext_metrics`;
}

/** Distinct domain/app count from inventory Site rollups (full range, not truncated table). */
async function countInventoryRollupEntities(startDate, endDate, opts = {}) {
  const domainExpr = rollupInvDomainExprSql();
  const params = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(params, filterExtra, opts);
  try {
    const { rows } = await query(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT DISTINCT ${domainExpr} AS k
         FROM rollup_inventory_kpi_daily
         WHERE TRUE${filterExtra}
           AND ${domainExpr} IS NOT NULL AND ${domainExpr} <> ''
         UNION
         SELECT DISTINCT LOWER(TRIM(inv_app)) AS k
         FROM rollup_inventory_kpi_daily
         WHERE TRUE${filterExtra}
           AND NULLIF(TRIM(inv_app), '') IS NOT NULL
       ) entities`,
      params
    );
    return Number(rows?.[0]?.n) || 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Distinct website domains + apps (not ad units). Used for "Total App & Website Domain".
 * Prefer SQL COUNT DISTINCT over this — truncated table samples under-count badly.
 */
function countAppAndWebsiteDomainsFromRows(rows = []) {
  const keys = new Set();
  for (const r of rows || []) {
    const domain = String(
      r.domainName || r.domain || r.gamDomain || r.DOMAIN || r.domain_name || ''
    ).trim().toLowerCase();
    const app = String(r.appId || r.appPackage || r.app_id || '').trim().toLowerCase();
    if (domain) keys.add(`web:${domain}`);
    if (app) keys.add(`app:${app}`);
  }
  return keys.size;
}

/**
 * Days of the range (YYYY-MM-DD) that `table` (a rollup table, fixed list) has no rows for, for the active network.
 * null when the check itself failed.
 */
async function rollupMissingDays(table, startDate, endDate) {
  if (!['rollup_inventory_kpi_daily', 'rollup_kpi_daily'].includes(table)) return null;
  try {
    const { rows } = await query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day
       FROM generate_series($2::date, $3::date, '1 day') AS d
       WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE client_id = $1::uuid AND report_date = d::date)
       ORDER BY d`,
      [requireClientId(), startDate, endDate],
      { statementTimeoutMs: 5000 }
    );
    return rows.map((r) => r.day);
  } catch (_) {
    return null;
  }
}

/**
 * Domain User table (one row per App ID + domain + site) straight from the daily rollups, grouped in SQL:
 * sites/domains from rollup_inventory_kpi_daily, apps from rollup_kpi_daily. The old path loaded every raw
 * line-item row of the range and grouped them in JS (minutes for a week).
 *
 * scope: { unrestricted } for the whole network, or { domains, sites, apps, adUnitNames, webInventoryOr } for a scoped user.
 * Returns { rows, missingDays }: days the rollups have not synced are listed (the rows then cover the other days only).
 * Returns null when it cannot answer at all (ad-unit grants, a failed coverage check, or no day synced) so the
 * caller keeps the raw path.
 */
async function fetchDomainUserRowsFromRollup(startDate, endDate, scope = {}) {
  const { rootDomainFromHost } = require('../utils/adUnit');
  const norm = (a) => (a || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const unrestricted = Boolean(scope.unrestricted);
  const domains = unrestricted ? [] : norm(scope.domains);
  const sites = unrestricted ? [] : norm(scope.sites);
  const apps = unrestricted ? [] : norm(scope.apps);
  const units = unrestricted ? [] : norm(scope.adUnitNames);
  // Ad-unit grants next to site/domain grants would need OR across two different slices: leave that to the raw path.
  if (units.length && (domains.length || sites.length)) return null;
  if (!unrestricted && !domains.length && !sites.length && !apps.length && !units.length) return { rows: [], missingDays: [] };

  const webWanted = unrestricted || domains.length > 0 || sites.length > 0;
  const appWanted = unrestricted || apps.length > 0;
  const unitWanted = units.length > 0;
  const [webMissing, appMissing] = await Promise.all([
    webWanted ? rollupMissingDays('rollup_inventory_kpi_daily', startDate, endDate) : [],
    (appWanted || unitWanted) ? rollupMissingDays('rollup_kpi_daily', startDate, endDate) : [],
  ]);
  if (webMissing === null || appMissing === null) return null;
  const missingDays = [...new Set([...webMissing, ...appMissing])].sort();
  // Nothing synced at all: the raw path is the only thing that could still answer.
  if (missingDays.length >= inclusiveDayCount(startDate, endDate)) return null;

  const timeout = { statementTimeoutMs: 20000 };
  const domainExpr = rollupInvDomainExprSql();
  const toRow = (r, base) => {
    const impression = Math.round(Number(r.impression) || 0);
    const clicks = Number(r.clicks) || 0;
    return {
      ...base,
      revenue: coerceWarehouseRevenue(r.revenue, impression),
      impression,
      fillRate: 0,
      ctr: impression > 0 && clicks > 0 ? +((clicks / impression) * 100).toFixed(2) : 0,
    };
  };

  const jobs = [];
  if (webWanted) {
    const params = [startDate, endDate];
    let extra = ' AND report_date BETWEEN $1::date AND $2::date';
    extra = appendRollupInventoryFilters(params, extra, {
      domains, sites, apps: [], adUnitNames: [], webInventoryOr: Boolean(scope.webInventoryOr), skipAdUnitLike: true,
    });
    // App-only rows carry no web dims; they come from the app part below.
    extra += ` AND (NULLIF(LOWER(TRIM(COALESCE(inv_site, ''))), '') IS NOT NULL OR COALESCE(${domainExpr}, '') <> '')`;
    jobs.push(query(
      `SELECT ${domainExpr} AS domain_name,
              COALESCE(NULLIF(LOWER(TRIM(COALESCE(inv_site, ''))), ''), '') AS site_url,
              COALESCE(SUM(impressions), 0)::float8 AS impression,
              COALESCE(SUM(revenue), 0)::float8 AS revenue,
              COALESCE(SUM(clicks), 0)::float8 AS clicks
       FROM rollup_inventory_kpi_daily WHERE TRUE${extra}
       GROUP BY 1, 2`,
      params,
      timeout
    ).then(({ rows }) => rows.map((r) => {
      const siteUrl = r.site_url || '';
      const domainName = (siteUrl && rootDomainFromHost(siteUrl)) || r.domain_name || '—';
      return toRow(r, { appId: '', domainName, siteName: siteUrl || '—', siteUrl });
    })));
  }
  if (appWanted) {
    const params = [startDate, endDate];
    let extra = ' AND report_date BETWEEN $1::date AND $2::date';
    extra = appendRollupInventoryFilters(params, extra, {
      domains: [], sites: [], adUnitNames: [], apps, skipAdUnitLike: true,
    });
    extra += ` AND COALESCE(inv_domain, '') = '' AND COALESCE(inv_site, '') = '' AND COALESCE(inv_ad_unit, '') = ''
      AND NULLIF(TRIM(COALESCE(inv_app, '')), '') IS NOT NULL`;
    jobs.push(query(
      `SELECT TRIM(inv_app) AS app_id,
              COALESCE(SUM(impressions), 0)::float8 AS impression,
              COALESCE(SUM(revenue), 0)::float8 AS revenue,
              COALESCE(SUM(clicks), 0)::float8 AS clicks
       FROM rollup_kpi_daily WHERE TRUE${extra}
       GROUP BY 1`,
      params,
      timeout
    ).then(({ rows }) => rows.map((r) => toRow(r, { appId: r.app_id, domainName: '—', siteName: '—', siteUrl: '' }))));
  }
  if (unitWanted) {
    // Ad-unit rows live in rollup_kpi_daily. An ad unit is named "<app package or website>_<slot>": group by that
    // root and show it as an App ID row (package) or a domain row (website). The caller has already dropped units
    // that sit inside an assigned app (they are in that app's row).
    const params = [startDate, endDate];
    let extra = ' AND report_date BETWEEN $1::date AND $2::date';
    extra = appendRollupInventoryFilters(params, extra, {
      domains: [], sites: [], apps: [], adUnitNames: units, skipAdUnitLike: true,
    });
    jobs.push(query(
      `SELECT ${domainExpr} AS root,
              COALESCE(SUM(impressions), 0)::float8 AS impression,
              COALESCE(SUM(revenue), 0)::float8 AS revenue,
              COALESCE(SUM(clicks), 0)::float8 AS clicks
       FROM rollup_kpi_daily WHERE TRUE${extra}
       GROUP BY 1`,
      params,
      timeout
    ).then(({ rows }) => rows.map((r) => {
      const root = String(r.root || '').trim();
      return root && root.includes('.') && isLikelyAppPackage(root)
        ? toRow(r, { appId: root, domainName: '—', siteName: '—', siteUrl: '' })
        : toRow(r, { appId: '', domainName: root || '—', siteName: '—', siteUrl: '' });
    })));
  }
  const parts = await Promise.all(jobs);
  return { rows: parts.flat().filter((r) => r.impression > 0 || r.revenue > 0), missingDays };
}

/**
 * Full dashboard bundle from rollup_inventory_kpi_daily (real SITE_NAME, daily rows).
 * Used for site/domain Inventory Breakdown — channel rollups lack request hosts.
 */
async function fetchInventoryRollupDashboardBundle(startDate, endDate, opts = {}) {
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, opts);
  const fromSql = `FROM rollup_inventory_kpi_daily WHERE TRUE${filterExtra}`;
  const domainExpr = rollupInvDomainExprSql();
  const tableLimit = Math.max(
    reportingTableLimit(startDate, endDate, opts.tableLimit, opts.exportAll),
    inclusiveDayCount(startDate, endDate) * Math.max((opts.sites || []).length + 2, 40),
    500
  );

  const [totalsRes, trendRes, entityRes, tableRows] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(impressions), 0)::float8 AS impressions,
         COALESCE(SUM(revenue), 0)::float8 AS revenue,
         COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
         COALESCE(SUM(clicks), 0)::float8 AS clicks,
         COALESCE(SUM(grain_count), 0)::int AS row_count
       ${fromSql}`,
      filterParams
    ),
    query(
      `SELECT
         to_char(report_date, 'YYYY-MM-DD') AS date,
         COALESCE(SUM(revenue), 0)::float8 AS earning,
         COALESCE(SUM(impressions), 0)::float8 AS impressions
       ${fromSql}
       GROUP BY report_date
       ORDER BY report_date`,
      filterParams
    ),
    query(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT DISTINCT ${domainExpr} AS k
         ${fromSql}
           AND ${domainExpr} IS NOT NULL AND ${domainExpr} <> ''
       ) entities`,
      filterParams
    ),
    fetchBundleDomainTableFromRollup(
      startDate,
      endDate,
      { ...opts, preferInventoryRollup: true },
      tableLimit
    ).catch(() => []),
  ]);

  const t = totalsRes.rows[0] || {};
  const impressions = Number(t.impressions) || 0;
  const revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  const clicks = Number(t.clicks) || 0;
  const grainCount = Number(t.row_count) || 0;
  if ((!grainCount || (impressions <= 0 && revenue <= 0)) && !tableRows.length) return null;

  const trend = (trendRes.rows || []).map((r) => {
    const imps = Math.round(Number(r.impressions) || 0);
    return {
      date: r.date,
      earning: coerceWarehouseRevenue(r.earning, imps),
      impressions: imps,
    };
  });
  const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
  const totalDomains = Number(entityRes.rows?.[0]?.n)
    || countAppAndWebsiteDomainsFromRows(tableRows);

  return {
    summary: {
      totalEarning: +Number(revenue).toFixed(2),
      totalEarningChange: 0,
      selectRange: +Number(revenue).toFixed(2),
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: Math.round(impressions),
      pageViewsChange: 0,
      impressions: Math.round(impressions),
      impressionsChange: 0,
      clicks: Math.round(clicks),
      clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue: +Number(revenue).toFixed(2),
      revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability,
      viewabilityChange: 0,
      totalDomains,
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated: grainCount > tableRows.length,
      allRows: false,
      compact: true,
    },
    grainCount: grainCount || tableRows.length,
    source: 'inventory-rollup',
  };
}

async function fetchBundleDomainTableFromRollup(startDate, endDate, opts, limit) {
  const domainExpr = rollupInvDomainExprSql();
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, opts);

  const grain = resolveTableRollupGroup(opts);
  const rangeDays = inclusiveDayCount(startDate, endDate);
  // Always keep daily rows so Inventory Breakdown DATE spans the full selected range
  // (period collapse stamped every row with endDate — looked like "only today").
  const periodAggregate = false;
  // Prefer inventory_core rollups for Site/Domain (real SITE_NAME). Channel rollups invent d1.* hosts.
  const rollupTable = opts.rollupTable === 'channel'
    ? 'rollup_kpi_daily'
    : (opts.rollupTable === 'inventory' || grain === 'site' || grain === 'domain')
      ? 'rollup_inventory_kpi_daily'
      : 'rollup_kpi_daily';
  const fromTable = rollupTable === 'rollup_inventory_kpi_daily'
    ? 'rollup_inventory_kpi_daily'
    : 'rollup_kpi_daily';

  let groupBy;
  let selectCols;
  let domainHaving = ` AND ${domainExpr} IS NOT NULL AND ${domainExpr} <> ''`;

  if (grain === 'ad_unit') {
    groupBy = periodAggregate
      ? `${domainExpr}, NULLIF(LOWER(TRIM(inv_site)), ''), NULLIF(TRIM(inv_ad_unit), '')`
      : `report_date, ${domainExpr}, NULLIF(LOWER(TRIM(inv_site)), ''), NULLIF(TRIM(inv_ad_unit), '')`;
    selectCols = `
       ${domainExpr} AS domain_name,
       COALESCE(NULLIF(LOWER(TRIM(inv_site)), ''), '') AS site_url,
       COALESCE(NULLIF(TRIM(inv_ad_unit), ''), '') AS ad_unit,
       '' AS app_id`;
  } else if (grain === 'app') {
    groupBy = periodAggregate
      ? `NULLIF(TRIM(inv_app), '')`
      : `report_date, NULLIF(TRIM(inv_app), '')`;
    selectCols = `
       '' AS domain_name,
       '' AS site_url,
       '' AS ad_unit,
       COALESCE(NULLIF(TRIM(inv_app), ''), '') AS app_id`;
    domainHaving = ` AND NULLIF(TRIM(inv_app), '') IS NOT NULL`;
  } else if (grain === 'site') {
    groupBy = periodAggregate
      ? `${domainExpr}, NULLIF(LOWER(TRIM(inv_site)), '')`
      : `report_date, ${domainExpr}, NULLIF(LOWER(TRIM(inv_site)), '')`;
    selectCols = `
       ${domainExpr} AS domain_name,
       COALESCE(NULLIF(LOWER(TRIM(inv_site)), ''), '') AS site_url,
       '' AS ad_unit,
       '' AS app_id`;
    // Keep unlabeled site hosts (empty domain) — channel rollups used to drop these.
    domainHaving = ` AND (
      (${domainExpr} IS NOT NULL AND ${domainExpr} <> '')
      OR NULLIF(LOWER(TRIM(inv_site)), '') IS NOT NULL
    )`;
  } else {
    groupBy = periodAggregate ? `${domainExpr}` : `report_date, ${domainExpr}`;
    selectCols = `
       ${domainExpr} AS domain_name,
       '' AS site_url,
       '' AS ad_unit,
       '' AS app_id`;
  }

  const runFrom = async (table) => {
    const params = [...filterParams];
    const dayCount = Math.max(1, rangeDays);
    const siteCount = (opts.sites || []).length;
    // Filtered sites: keep every matching site every day (datewise, not period total).
    // Unfiltered: enough top sites/day so long presets still span the full range.
    // Export (opts.exportAll): every site/day row up to the export limit, no top-N per day and no 20k ceiling.
    const perDayTarget = opts.exportAll
      ? limit
      : siteCount > 0 && siteCount <= 50
        ? Math.max(siteCount + 5, 15)
        : (table === 'rollup_inventory_kpi_daily'
          // Every site/day row (a day has ~100 sites): a top-N per day dropped the long tail, so the table
          // showed fewer records and less revenue than the Dashboard for the same range.
          ? 2000
          : Math.max(15, Math.min(100, Math.ceil(limit / dayCount))));
    const outerLimit = opts.exportAll
      ? limit
      : (table === 'rollup_inventory_kpi_daily' && !(siteCount > 0 && siteCount <= 50)
        ? 50000
        : Math.min(20000, Math.max(limit, dayCount * perDayTarget)));
    params.push(perDayTarget);
    const perDayIdx = params.length;
    params.push(outerLimit);
    const limitIdx = params.length;
    const qOpts = opts.statementTimeoutMs
      ? { statementTimeoutMs: opts.statementTimeoutMs }
      : {};
    const { rows } = await query(
      `WITH agg AS (
         SELECT
           report_date,
           ${selectCols},
           COALESCE(SUM(impressions), 0)::float8 AS impression,
           COALESCE(SUM(revenue), 0)::float8 AS revenue_raw,
           CASE WHEN COALESCE(SUM(impressions), 0) > 0
             THEN COALESCE(SUM(viewable_weight), 0) / COALESCE(SUM(impressions), 0)
             ELSE 0
           END AS viewable_raw,
           COALESCE(SUM(clicks), 0)::float8 AS clicks,
           COALESCE(MAX(currency), 'USD') AS currency
         FROM ${table}
         WHERE TRUE${filterExtra}${domainHaving}
         GROUP BY ${groupBy}
         HAVING COALESCE(SUM(impressions), 0) > 0 OR COALESCE(SUM(revenue), 0) > 0
       ),
       ranked AS (
         SELECT *,
           ROW_NUMBER() OVER (
             PARTITION BY report_date
             ORDER BY revenue_raw DESC, impression DESC
           ) AS day_rank
         FROM agg
       )
       SELECT
         to_char(report_date, 'YYYY-MM-DD') AS report_date,
         domain_name, site_url, ad_unit, app_id,
         impression, revenue_raw, viewable_raw, clicks, currency
       FROM ranked
       WHERE day_rank <= $${perDayIdx}
       ORDER BY report_date ASC, revenue_raw DESC, impression DESC
       LIMIT $${limitIdx}`,
      params,
      qOpts
    );
    return (rows || []).map(mapDomainTableRow);
  };

  if (fromTable === 'rollup_inventory_kpi_daily') {
    try {
      const invRows = await runFrom('rollup_inventory_kpi_daily');
      if (invRows.length) return invRows;
    } catch (e) {
      // Table may not exist yet on first boot — fall through to channel rollups.
      if (!/does not exist|relation/i.test(e.message || '')) {
        logger.warn('Inventory rollup table read failed:', e.message);
      }
    }
    // Empty inventory rollups: never fall back to channel hosts on long ranges (wrong Site).
    if (
      opts.rollupTable === 'inventory'
      || opts.preferInventoryRollup
      || rangeDays > DASHBOARD_ROLLUP_FIRST_DAYS
    ) return [];
  }

  return runFrom('rollup_kpi_daily');
}

/** Full domain-level table rows (SQL aggregates — no raw-row sampling). */
async function fetchBundleTableRows(startDate, endDate, opts, tableLimit) {
  const limit = opts.exportAll
    ? Math.max(parseInt(tableLimit, 10) || 0, 50)
    : Math.min(Math.max(parseInt(tableLimit, 10) || 2500, 50), 10000);
  const tableOpts = {
    exportAll: opts.exportAll,
    countryNames: opts.countryNames,
    adUnitNames: opts.adUnitNames,
    domains: opts.domains,
    sites: opts.sites,
    apps: opts.apps,
    tableLimit: limit,
    groupByCountry: opts.groupByCountry,
    groupByDevice: opts.groupByDevice,
    groupByApp: opts.groupByApp,
    groupBySite: opts.groupBySite,
    tableGrain: opts.tableGrain,
  };

  // Country/device dims (or country filter): rollups lack geo — aggregate from grain.
  if (wantsGeoTableDims(opts)) {
    const rows = await fetchGrainDomainTableRows(startDate, endDate, tableOpts);
    return rows.map(mapDomainTableRow);
  }

  const rollupRows = await fetchBundleDomainTableFromRollup(startDate, endDate, opts, limit);
  if (rollupRows.length) return rollupRows;

  const grainRows = await fetchGrainDomainTableRows(startDate, endDate, tableOpts);
  return grainRows.map(mapDomainTableRow);
}

/**
 * Fast dashboard bundle from precomputed rollups (same numbers as lean grain aggregates).
 * Country filter forces grain fallback (dim rollups are network-wide).
 */
async function fetchDashboardBundleFromRollups(startDate, endDate, opts = {}) {
  // Rollups have no country/device grain — never use them when Reporting needs geo dims.
  if (opts.countryNames && opts.countryNames.length) return null;
  if (wantsGeoTableDims(opts)) return null;

  const tableLimit = reportingTableLimit(startDate, endDate, opts.tableLimit, opts.exportAll);
  const skipCharts = Boolean(opts.skipCharts || opts.reportingFast);
  const skipTable = Boolean(opts.skipTable);
  const filterParams = [startDate, endDate];
  let filterExtra = ` AND report_date BETWEEN $1::date AND $2::date`;
  filterExtra = appendRollupInventoryFilters(filterParams, filterExtra, opts);
  const kpiFrom = `FROM rollup_kpi_daily WHERE TRUE${filterExtra}`;

  const domainExpr = rollupInvDomainExprSql();
  const [{ rows: totalsRows }, { rows: trendRaw }, { rows: entityRows }, tableRowsEarly] = await Promise.all([
    query(
      `SELECT
         COALESCE(SUM(impressions), 0)::float8 AS impressions,
         COALESCE(SUM(revenue), 0)::float8 AS revenue,
         COALESCE(SUM(viewable_weight), 0)::float8 AS viewable_weight,
         COALESCE(SUM(clicks), 0)::float8 AS clicks,
         COALESCE(SUM(grain_count), 0)::int AS row_count
       ${kpiFrom}`,
      filterParams
    ),
    query(
      `SELECT
         to_char(report_date, 'YYYY-MM-DD') AS date,
         COALESCE(SUM(revenue), 0)::float8 AS earning,
         COALESCE(SUM(impressions), 0)::float8 AS impressions
       ${kpiFrom}
       GROUP BY report_date
       ORDER BY report_date`,
      filterParams
    ),
    query(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT DISTINCT ${domainExpr} AS k
         ${kpiFrom}
           AND ${domainExpr} IS NOT NULL AND ${domainExpr} <> ''
         UNION
         SELECT DISTINCT LOWER(TRIM(inv_app)) AS k
         ${kpiFrom}
           AND NULLIF(TRIM(inv_app), '') IS NOT NULL
       ) entities`,
      filterParams
    ),
    (skipCharts && !skipTable)
      ? fetchBundleTableRows(startDate, endDate, opts, tableLimit)
      : Promise.resolve(null),
  ]);

  const t = totalsRows[0] || {};
  let impressions = Number(t.impressions) || 0;
  let revenue = coerceWarehouseRevenue(t.revenue, impressions);
  let viewableWeight = Number(t.viewable_weight) || 0;
  let clicks = Number(t.clicks) || 0;
  let grainCount = Number(t.row_count) || 0;
  const totalDomains = Number(entityRows?.[0]?.n) || 0;
  if (!grainCount || (impressions <= 0 && revenue <= 0)) return null;

  const trend = (trendRaw || []).map((r) => {
    const impressions = Math.round(Number(r.impressions) || 0);
    return {
      date: r.date,
      earning: coerceWarehouseRevenue(r.earning, impressions),
      impressions,
    };
  });

  if (skipCharts) {
    const tableRows = tableRowsEarly || [];
    const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
    return {
      summary: {
        totalEarning: +Number(revenue).toFixed(2),
        totalEarningChange: 0,
        selectRange: +Number(revenue).toFixed(2),
        selectRangeChange: 0,
        last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
        last7DaysChange: 0,
        pageViews: Math.round(impressions),
        pageViewsChange: 0,
        impressions: Math.round(impressions),
        impressionsChange: 0,
        clicks: Math.round(clicks),
        clicksChange: 0,
        ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
        revenue: +Number(revenue).toFixed(2),
        revenueChange: 0,
        ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
        ecpmChange: 0,
        viewability,
        viewabilityChange: 0,
        totalDomains: totalDomains || countAppAndWebsiteDomainsFromRows(tableRows),
        currency: opts.currency || 'USD',
      },
      trend,
      charts: { revenue: [], device: [], country: [], performance: [] },
      rows: tableRows,
      pagination: {
        totalRows: tableRows.length,
        returnedRows: tableRows.length,
        truncated: grainCount > tableRows.length,
        allRows: false,
        compact: true,
      },
      grainCount,
      source: 'rollup',
    };
  }

  const { rows: domainRaw } = await query(
    `SELECT
       ${rollupInvDomainExprSql()} AS name,
       COALESCE(SUM(revenue), 0)::float8 AS value
     ${kpiFrom}
     GROUP BY 1
     HAVING ${rollupInvDomainExprSql()} IS NOT NULL
       AND ${rollupInvDomainExprSql()} <> ''
     ORDER BY value DESC
     LIMIT 10`,
    filterParams
  );
  let revenueShare = domainRaw
    .map((r) => ({
      name: String(r.name || '').trim(),
      value: coerceWarehouseRevenue(r.value, impressions),
    }))
    .filter((r) => r.name && r.value > 0);

  const { rows: perfRaw } = await query(
    `SELECT
       NULLIF(TRIM(inv_ad_unit), '') AS name,
       COALESCE(SUM(revenue), 0)::float8 AS revenue,
       COALESCE(SUM(impressions), 0)::float8 AS impressions
     ${kpiFrom}
     GROUP BY 1
     HAVING NULLIF(TRIM(inv_ad_unit), '') IS NOT NULL
     ORDER BY revenue DESC
     LIMIT 6`,
    filterParams
  );
  const performance = perfRaw.map((e) => {
    const imp = Number(e.impressions) || 0;
    const rev = coerceWarehouseRevenue(e.revenue, imp);
    return {
      name: String(e.name || '').trim(),
      revenue: rev,
      impressions: Math.round(imp),
      ecpm: imp > 0 ? +((rev / imp) * 1000).toFixed(2) : 0,
      ctr: 0,
      viewability: 0,
      score: rev,
    };
  }).filter((e) => e.name && (e.revenue > 0 || e.impressions > 0));

  // Country/device from dim rollups when unfiltered; when inventory-filtered, derive skip
  // (cannot correctly filter network-wide dim rollups) — leave empty arrays.
  let deviceShare = [];
  let countryShare = [];
  if (!hasRollupInventoryOpts(opts)) {
    const dimParams = [requireClientId(), startDate, endDate];
    const { rows: deviceRaw } = await query(
      `SELECT dim_value AS name, COALESCE(SUM(revenue), 0)::float8 AS value
       FROM rollup_dim_daily
       WHERE client_id = $1::uuid
         AND report_date BETWEEN $2::date AND $3::date AND dim_kind = 'device'
       GROUP BY dim_value`,
      dimParams
    );
    const deviceMap = new Map();
    for (const r of deviceRaw) {
      const bucket = friendlyDeviceBucket(r.name);
      if (!bucket) continue;
      const value = Number(r.value) || 0;
      if (value <= 0) continue;
      deviceMap.set(bucket, (deviceMap.get(bucket) || 0) + value);
    }
    deviceShare = Array.from(deviceMap.entries())
      .map(([name, value]) => ({ name, value: +Number(value).toFixed(2) }))
      .sort((a, b) => b.value - a.value);

    const { rows: countryRaw } = await query(
      `SELECT dim_value AS name, COALESCE(SUM(revenue), 0)::float8 AS value
       FROM rollup_dim_daily
       WHERE client_id = $1::uuid
         AND report_date BETWEEN $2::date AND $3::date AND dim_kind = 'country'
       GROUP BY dim_value
       ORDER BY value DESC
       LIMIT 10`,
      dimParams
    );
    countryShare = countryRaw
      .map((r) => ({ name: String(r.name || '').trim(), value: +Number(r.value || 0).toFixed(2) }))
      .filter((r) => r.name && r.value > 0);
  }

  const tableRows = await fetchBundleTableRows(startDate, endDate, opts, tableLimit);

  const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
  const summary = {
    totalEarning: +Number(revenue).toFixed(2),
    totalEarningChange: 0,
    selectRange: +Number(revenue).toFixed(2),
    selectRangeChange: 0,
    last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
    last7DaysChange: 0,
    pageViews: Math.round(impressions),
    pageViewsChange: 0,
    impressions: Math.round(impressions),
    impressionsChange: 0,
    clicks: Math.round(clicks),
    clicksChange: 0,
    ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
    revenue: +Number(revenue).toFixed(2),
    revenueChange: 0,
    ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
    ecpmChange: 0,
    viewability,
    viewabilityChange: 0,
    totalDomains: totalDomains || countAppAndWebsiteDomainsFromRows(tableRows),
    currency: opts.currency || 'USD',
  };

  const selectedDomains = (opts.selectedDomains || [])
    .map((d) => String(d || '').trim())
    .filter(Boolean);
  if (selectedDomains.length > 0 && selectedDomains.length < 10 && !selectedDomains.includes('__ALL__')) {
    const by = new Map(revenueShare.map((x) => [x.name.toLowerCase(), x]));
    revenueShare = selectedDomains.map((sel) => {
      const hit = by.get(sel.toLowerCase());
      return { name: hit?.name || sel, value: hit?.value || 0 };
    });
  }

  return {
    summary,
    trend,
    charts: {
      revenue: revenueShare,
      device: deviceShare,
      country: countryShare,
      performance,
    },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated: grainCount > tableRows.length,
      allRows: false,
      compact: true,
    },
    grainCount,
    source: 'rollup',
  };
}

/**
 * Resolve inventory filter names → typed dim IDs (one query per dim table).
 * Lets Reporting filter report_grain by integer IDs with no JOINs on the hot path.
 */
/**
 * name -> dim id cache. Only names that resolved are cached, so a site/ad unit added by a
 * later sync is picked up on the next request instead of staying "not found" until expiry.
 */
const DIM_ID_CACHE_TTL_MS = Math.max(0, parseInt(process.env.DIM_ID_CACHE_TTL_MS || '600000', 10) || 0);
const DIM_ID_CACHE_MAX = 20000;
const dimIdCache = new Map(); // `${kind}|${clientId}|${name}` -> { id, exp }

async function resolveDimIdsCached(kind, table, clientId, names) {
  if (!names.length) return [];
  const now = Date.now();
  const ids = [];
  const missing = [];
  for (const n of names) {
    const hit = DIM_ID_CACHE_TTL_MS ? dimIdCache.get(`${kind}|${clientId}|${n}`) : null;
    if (hit && hit.exp > now) ids.push(hit.id);
    else missing.push(n);
  }
  if (!missing.length) return ids;
  const { rows } = table === 'dim_country'
    ? await query(
      `SELECT id, LOWER(TRIM(name)) AS n FROM dim_country WHERE LOWER(TRIM(name)) = ANY($1::text[])`,
      [missing]
    )
    : await query(
      `SELECT id, LOWER(TRIM(name)) AS n FROM ${table}
       WHERE client_id = $1::uuid AND LOWER(TRIM(name)) = ANY($2::text[])`,
      [clientId, missing]
    );
  for (const r of rows) {
    const id = Number(r.id);
    if (!(id > 0)) continue;
    ids.push(id);
    if (DIM_ID_CACHE_TTL_MS) {
      if (dimIdCache.size >= DIM_ID_CACHE_MAX) dimIdCache.clear();
      dimIdCache.set(`${kind}|${clientId}|${r.n}`, { id, exp: now + DIM_ID_CACHE_TTL_MS });
    }
  }
  return ids;
}

async function resolveInventoryFilterIds(clientId, opts = {}) {
  const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const sites = expandSiteHostAliases(
    (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
  );
  const adUnits = (opts.adUnitNames || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  const countries = (opts.countryNames || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);

  const [domainIds, siteIds, adUnitIds, countryIds] = await Promise.all([
    resolveDimIdsCached('domain', 'dim_domain', clientId, domains),
    resolveDimIdsCached('site', 'dim_site', clientId, sites),
    resolveDimIdsCached('adunit', 'dim_ad_unit', clientId, adUnits),
    resolveDimIdsCached('country', 'dim_country', 'all', countries),
  ]);

  return { domainIds, siteIds, adUnitIds, countryIds };
}

/**
 * Assigned site hosts sometimes aren't in dim_site yet.
 * NEVER clear an explicit site filter to "continue with domain grain" — that widened
 * results to whole-domain / blank Domain·Site rows (e.g. ~$628 with "—") and made
 * domain-user site filters disagree with admin site totals.
 * Callers already return [] when sites were requested but siteIds stayed empty.
 */
function softenUnresolvedSiteFilters(opts = {}, ids = {}) {
  const sites = opts.sites || [];
  if (!sites.length || (ids.siteIds || []).length) {
    return { opts, ids, softened: false };
  }
  logger.info(
    `inventory_core: ${sites.length} site filter(s) unresolved in dim_site — keeping site filter (no widen)`
  );
  return { opts, ids, softened: false };
}

async function hydrateGrainIdRows(rawRows) {
  if (!rawRows?.length) return [];
  const { rootDomainFromHost } = require('../utils/adUnit');
  const domainIds = [...new Set(rawRows.map((r) => Number(r.domain_id) || 0).filter((n) => n > 0))];
  const siteIds = [...new Set(rawRows.map((r) => Number(r.site_id) || 0).filter((n) => n > 0))];
  const adUnitIds = [...new Set(rawRows.map((r) => Number(r.ad_unit_id) || 0).filter((n) => n > 0))];
  const countryIds = [...new Set(rawRows.map((r) => Number(r.country_id) || 0).filter((n) => n > 0))];
  const deviceIds = [...new Set(rawRows.map((r) => Number(r.device_id) || 0).filter((n) => n > 0))];

  const [domains, sites, adUnits, countries, devices] = await Promise.all([
    domainIds.length
      ? query(`SELECT id, name FROM dim_domain WHERE id = ANY($1::int[])`, [domainIds])
      : Promise.resolve({ rows: [] }),
    siteIds.length
      ? query(`SELECT id, name FROM dim_site WHERE id = ANY($1::int[])`, [siteIds])
      : Promise.resolve({ rows: [] }),
    adUnitIds.length
      ? query(`SELECT id, name FROM dim_ad_unit WHERE id = ANY($1::int[])`, [adUnitIds])
      : Promise.resolve({ rows: [] }),
    countryIds.length
      ? query(`SELECT id, name FROM dim_country WHERE id = ANY($1::int[])`, [countryIds])
      : Promise.resolve({ rows: [] }),
    deviceIds.length
      ? query(`SELECT id, name FROM dim_device WHERE id = ANY($1::int[])`, [deviceIds])
      : Promise.resolve({ rows: [] }),
  ]);

  const dMap = new Map(domains.rows.map((r) => [Number(r.id), r.name]));
  const sMap = new Map(sites.rows.map((r) => [Number(r.id), r.name]));
  const aMap = new Map(adUnits.rows.map((r) => [Number(r.id), r.name]));
  const cMap = new Map(countries.rows.map((r) => [Number(r.id), r.name]));
  const vMap = new Map(devices.rows.map((r) => [Number(r.id), r.name]));

  return rawRows.map((r) => {
    const siteUrl = String(sMap.get(Number(r.site_id)) || '').trim().toLowerCase();
    const adUnit = aMap.get(Number(r.ad_unit_id)) || '';
    const domainName = rootDomainFromHost(siteUrl)
      || String(dMap.get(Number(r.domain_id)) || '').trim().toLowerCase()
      || domainFromAdUnit(adUnit)
      || '';
    return mapDomainTableRow({
      report_date: r.report_date,
      domain_name: domainName,
      site_url: siteUrl,
      ad_unit: adUnit,
      app_id: r.app_id || '',
      country: cMap.get(Number(r.country_id)) || '',
      device: vMap.get(Number(r.device_id)) || '',
      impression: r.impression,
      revenue_raw: r.revenue_raw,
      viewable_raw: r.viewable_raw,
      clicks: r.clicks,
      unfilled: r.unfilled,
      currency: r.currency,
      ext_metrics: r.ext_metrics || {},
    });
  });
}

/**
 * Reporting-only fast path: rollups when safe; otherwise ID-filtered grain
 * aggregates (no dim JOINs on millions of rows). Target: seconds, not minutes.
 */
/**
 * Long range + country breakdown + narrow inventory filter, answered from rollup_unit_country_daily.
 * Returns null unless every day that has data is already summarized (then the caller falls back).
 */
async function fetchUnitCountryRollupBundle(startDate, endDate, opts = {}) {
  // Domain roots are derived and site is only the ad unit's dominant site here, so site /
  // domain filters need the exact per-site rows: use the windowed path for those.
  if ((opts.domains || []).length || (opts.sites || []).length) return null;
  const clientId = requireClientId();
  if (!(opts.adUnitNames || []).length) return null;

  // Names -> ids (small dim lookups), then filter the summary table by id.
  const ids = await resolveInventoryFilterIds(clientId, { ...opts, apps: [], domains: [] });
  if ((opts.adUnitNames || []).length && !ids.adUnitIds.length) return null;
  if ((opts.sites || []).length && !ids.siteIds.length) return null;
  if ((opts.countryNames || []).length && !ids.countryIds.length) return null;

  // Coverage: every day that has any data must exist in the summary table.
  const { rows: cov } = await query(
    `SELECT
       (SELECT COUNT(DISTINCT report_date) FROM rollup_unit_country_daily
         WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date) AS have,
       (SELECT COUNT(DISTINCT report_date) FROM rollup_kpi_daily
         WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date) AS need`,
    [clientId, startDate, endDate]
  );
  const have = Number(cov[0]?.have) || 0;
  const need = Number(cov[0]?.need) || 0;
  if (!have || have < need) return null;

  const params = [clientId, startDate, endDate];
  let where = 'client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date';
  if (ids.adUnitIds.length) { params.push(ids.adUnitIds); where += ` AND ad_unit_id = ANY($${params.length}::int[])`; }
  if (ids.siteIds.length) { params.push(ids.siteIds); where += ` AND site_id = ANY($${params.length}::int[])`; }
  if (ids.countryIds.length) { params.push(ids.countryIds); where += ` AND country_id = ANY($${params.length}::int[])`; }
  // 30+ days x ad units x countries easily passes 15k rows; the old cap + date order cut off the
  // LAST days of the range. Keep the biggest rows when truncating, and allow more of them.
  const cap = opts.exportAll
    ? reportingTableLimit(startDate, endDate, opts.tableLimit, true)
    : Math.min(Math.max(parseInt(opts.tableLimit, 10) || 25000, 50000), 100000);

  const [{ rows }, { rows: trendRows }] = await Promise.all([
    query(
      `SELECT * FROM (
         SELECT to_char(report_date, 'YYYY-MM-DD') AS report_date, ad_unit_id, country_id, site_id, domain_id,
                impressions AS impression, revenue AS revenue_raw, clicks,
                CASE WHEN impressions > 0 THEN viewable_weight / impressions ELSE 0 END AS viewable_raw, currency
         FROM rollup_unit_country_daily WHERE ${where}
         ORDER BY revenue DESC LIMIT ${cap}
       ) t ORDER BY report_date ASC, revenue_raw DESC`,
      params
    ),
    query(
      `SELECT to_char(report_date, 'YYYY-MM-DD') AS date,
              COALESCE(SUM(revenue), 0)::float8 AS earning, COALESCE(SUM(impressions), 0)::float8 AS impressions
       FROM rollup_unit_country_daily WHERE ${where}
       GROUP BY report_date ORDER BY report_date`,
      params
    ),
  ]);
  if (!rows.length) return null;

  // Names for the ids that actually appear (a few small dim reads) -> same row shape as grain rows.
  // Summary rows carry no app; with exactly one App ID selected every ad unit belongs to it.
  const singleApp = (opts.apps || []).length === 1 ? String(opts.apps[0] || '') : '';
  const tableRows = await hydrateGrainIdRows(rows.map((r) => ({ ...r, device_id: 0, app_id: singleApp })));
  const trend = trendRows.map((t) => {
    const imps = Math.round(Number(t.impressions) || 0);
    return { date: t.date, earning: coerceWarehouseRevenue(t.earning, imps), impressions: imps };
  });
  const impressions = tableRows.reduce((a, r) => a + (Number(r.impression) || 0), 0);
  const revenue = +tableRows.reduce((a, r) => a + (Number(r.revenue) || 0), 0).toFixed(2);
  const clicks = tableRows.reduce((a, r) => a + (Number(r.clicks) || 0), 0);
  const viewWeighted = tableRows.reduce((a, r) => a + (Number(r.viewableRate) || 0) * (Number(r.impression) || 0), 0);
  return {
    summary: {
      totalEarning: revenue, totalEarningChange: 0, selectRange: revenue, selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2), last7DaysChange: 0,
      pageViews: Math.round(impressions), pageViewsChange: 0,
      impressions: Math.round(impressions), impressionsChange: 0,
      clicks: Math.round(clicks), clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue, revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0, ecpmChange: 0,
      viewability: impressions > 0 ? +(viewWeighted / impressions).toFixed(1) : 0, viewabilityChange: 0,
      totalDomains: countAppAndWebsiteDomainsFromRows(tableRows),
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length, returnedRows: tableRows.length,
      truncated: tableRows.length >= cap, allRows: false, compact: true,
    },
    grainCount: tableRows.length,
    source: 'reporting-unit-country-rollup',
  };
}

/**
 * Date x Ad Unit (no country/device/app breakdown) from rollup_unit_country_daily, summed over country.
 * Verified equal to the raw inventory_core totals per day. Replaces the raw-grain scan (minutes for 7 days)
 * and, on long ranges, the Site/Domain rollup table that ignored the Ad Unit column.
 * Returns null unless every day that has data is present in the table (caller falls back).
 */
async function fetchUnitDailyRollupBundle(startDate, endDate, opts = {}) {
  const clientId = requireClientId();
  const days = [];
  for (let d = startDate; d <= endDate; d = shiftYMD(d, 1)) days.push(d);
  if (!days.length || days.length > 400) return null;

  // Grain of the answer: Date x Ad Unit, Date x Country, or Date x Ad Unit x Country.
  const byUnit = Boolean(opts.wantsAdUnitCol);
  const byCountry = Boolean(opts.groupByCountry || (opts.countryNames || []).length);
  if (!byUnit && !byCountry) return null;

  const ids = await resolveInventoryFilterIds(clientId, { ...opts, apps: [], domains: [], sites: [] });
  if ((opts.adUnitNames || []).length && !ids.adUnitIds.length) return null;
  if ((opts.countryNames || []).length && !ids.countryIds.length) return null;

  // Coverage by per-day indexed probes (a COUNT(DISTINCT) over the range scans every row).
  const { rows: cov } = await query(
    `SELECT to_char(t.d, 'YYYY-MM-DD') AS d,
            EXISTS (SELECT 1 FROM rollup_inventory_kpi_daily k WHERE k.client_id = $1::uuid AND k.report_date = t.d) AS need,
            EXISTS (SELECT 1 FROM rollup_unit_country_daily u WHERE u.client_id = $1::uuid AND u.report_date = t.d) AS have
     FROM unnest($2::date[]) AS t(d)`,
    [clientId, days]
  );
  if (!cov.some((r) => r.have)) return null;
  if (cov.some((r) => r.need && !r.have)) return null;
  const haveDays = cov.filter((r) => r.have).map((r) => r.d);

  const params = [clientId, haveDays];
  let where = 'client_id = $1::uuid AND report_date = ANY($2::date[])';
  if (ids.adUnitIds.length) { params.push(ids.adUnitIds); where += ` AND ad_unit_id = ANY($${params.length}::int[])`; }
  if (ids.countryIds.length) { params.push(ids.countryIds); where += ` AND country_id = ANY($${params.length}::int[])`; }

  // Only the columns the report asks for are grouped, so a Date x Country report sums over ad units.
  const groupCols = ['report_date'];
  const selectIds = ['to_char(report_date, \'YYYY-MM-DD\') AS report_date'];
  if (byUnit) {
    groupCols.push('ad_unit_id', 'site_id', 'domain_id');
    selectIds.push('ad_unit_id', 'site_id', 'domain_id');
  } else {
    selectIds.push('0 AS ad_unit_id', '0 AS site_id', '0 AS domain_id');
  }
  if (byCountry) { groupCols.push('country_id'); selectIds.push('country_id'); } else { selectIds.push('0 AS country_id'); }

  const { rows } = await query(
    `SELECT ${selectIds.join(', ')},
            SUM(impressions)::float8 AS impression, SUM(revenue)::float8 AS revenue_raw, SUM(clicks)::float8 AS clicks,
            CASE WHEN SUM(impressions) > 0 THEN SUM(viewable_weight) / SUM(impressions) ELSE 0 END::float8 AS viewable_raw,
            MAX(currency) AS currency
     FROM rollup_unit_country_daily
     WHERE ${where}
     GROUP BY ${groupCols.join(', ')}`,
    params,
    { statementTimeoutMs: 90000 }
  );
  if (!rows.length) return null;

  return finishGroupedRollupBundle(rows, startDate, endDate, opts, 'reporting-unit-daily-rollup');
}

/**
 * Shared tail of the rollup-backed Reporting paths. rows: grouped result rows {report_date, [ad_unit_id, site_id,
 * domain_id, country_id, device_id, app_id], impression, revenue_raw, clicks, viewable_raw, currency}. Totals and
 * trend come from the COMPLETE set; only the table is cut to the biggest rows (or to the export limit).
 */
async function finishGroupedRollupBundle(rows, startDate, endDate, opts, source) {
  // Totals + trend from the COMPLETE set, then truncate the table to the biggest rows.
  let impressions = 0; let revenueRaw = 0; let clicks = 0; let viewWeight = 0;
  const trendMap = new Map();
  for (const r of rows) {
    const imp = Number(r.impression) || 0;
    const rev = Number(r.revenue_raw) || 0;
    impressions += imp; revenueRaw += rev; clicks += Number(r.clicks) || 0;
    viewWeight += (Number(r.viewable_raw) || 0) * imp;
    const tr = trendMap.get(r.report_date) || { date: r.report_date, earning: 0, impressions: 0 };
    tr.earning += rev; tr.impressions += imp;
    trendMap.set(r.report_date, tr);
  }
  const cap = opts.exportAll
    ? reportingTableLimit(startDate, endDate, opts.tableLimit, true)
    : Math.min(Math.max(parseInt(opts.tableLimit, 10) || 25000, 50000), 100000);
  const kept = rows.length > cap
    ? [...rows].sort((a, b) => (Number(b.revenue_raw) || 0) - (Number(a.revenue_raw) || 0)).slice(0, cap)
    : rows;
  kept.sort((a, b) => String(a.report_date).localeCompare(String(b.report_date))
    || (Number(b.revenue_raw) || 0) - (Number(a.revenue_raw) || 0));
  const tableRows = await hydrateGrainIdRows(kept.map((r) => ({ ...r, country_id: r.country_id || 0, device_id: r.device_id || 0, app_id: r.app_id || '' })));
  const trend = [...trendMap.values()]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((t) => ({ date: t.date, earning: coerceWarehouseRevenue(t.earning, Math.round(t.impressions)), impressions: Math.round(t.impressions) }));
  const revenue = +coerceWarehouseRevenue(revenueRaw, Math.round(impressions)).toFixed(2);
  const imp = Math.round(impressions);
  return {
    summary: {
      totalEarning: revenue, totalEarningChange: 0, selectRange: revenue, selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2), last7DaysChange: 0,
      pageViews: imp, pageViewsChange: 0, impressions: imp, impressionsChange: 0,
      clicks: Math.round(clicks), clicksChange: 0,
      ctr: imp > 0 ? +((clicks / imp) * 100).toFixed(4) : 0,
      revenue, revenueChange: 0,
      ecpm: imp > 0 ? +((revenue / imp) * 1000).toFixed(2) : 0, ecpmChange: 0,
      viewability: impressions > 0 ? +(viewWeight / impressions).toFixed(1) : 0, viewabilityChange: 0,
      totalDomains: countAppAndWebsiteDomainsFromRows(tableRows),
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: rows.length, returnedRows: tableRows.length,
      truncated: rows.length > tableRows.length, allRows: rows.length <= tableRows.length, compact: true,
    },
    grainCount: rows.length,
    source,
  };
}


/**
 * Country next to Site/Domain, App ID or Device, from the country-grain rollups:
 *   site   -> rollup_site_country_daily   (date x site x domain x country)
 *   app    -> rollup_app_country_daily    (date x app id x country)
 *   device -> rollup_country_device_daily (date x country x device)
 * Returns null when the report is not one of those shapes (domain / ad-unit filters and mixed web+app are left to
 * the raw-grain path), when the tables are missing, or when a day that has data is not in the table yet.
 */
async function fetchCountryGrainRollupBundle(startDate, endDate, opts = {}) {
  const byCountry = Boolean(opts.groupByCountry || (opts.countryNames || []).length);
  const hasSites = (opts.sites || []).length > 0;
  const hasApps = (opts.apps || []).length > 0;
  const hasDomains = (opts.domains || []).length > 0;
  const hasUnit = Boolean(opts.wantsAdUnitCol) || (opts.adUnitNames || []).length > 0;
  const siteDim = Boolean(opts.groupBySite || opts.siteDomainColRequested || hasSites
    || opts.tableGrain === 'site' || opts.tableGrain === 'domain');
  const appDim = Boolean(opts.groupByApp || hasApps);
  if (hasUnit || hasDomains) return null;

  let kind = null;
  if (opts.groupByDevice) {
    if (!siteDim && !appDim) kind = 'device';
  } else if (byCountry) {
    if (appDim && !siteDim) kind = 'app';
    else if (siteDim && !appDim) kind = 'site';
  }
  if (!kind) return null;
  if (!(await require('./reportGrainStore').countryGrainTablesExist())) return null;

  const clientId = requireClientId();
  const table = {
    site: 'rollup_site_country_daily',
    app: 'rollup_app_country_daily',
    device: 'rollup_country_device_daily',
  }[kind];
  const days = [];
  for (let d = startDate; d <= endDate; d = shiftYMD(d, 1)) days.push(d);
  if (!days.length || days.length > 400) return null;

  const ids = await resolveInventoryFilterIds(clientId, { ...opts, apps: [], domains: [], adUnitNames: [] });
  if (hasSites && !ids.siteIds.length) return null;
  if ((opts.countryNames || []).length && !ids.countryIds.length) return null;

  // Coverage by per-day indexed probes: every day the country rollup knows about must be in this table too.
  const { rows: cov } = await query(
    `SELECT to_char(t.d, 'YYYY-MM-DD') AS d,
            EXISTS (SELECT 1 FROM rollup_unit_country_daily u WHERE u.client_id = $1::uuid AND u.report_date = t.d) AS need,
            EXISTS (SELECT 1 FROM ${table} r WHERE r.client_id = $1::uuid AND r.report_date = t.d) AS have
     FROM unnest($2::date[]) AS t(d)`,
    [clientId, days]
  );
  if (!cov.some((r) => r.have)) return null;
  if (cov.some((r) => r.need && !r.have)) return null;
  const haveDays = cov.filter((r) => r.have).map((r) => r.d);

  const params = [clientId, haveDays];
  let where = 'client_id = $1::uuid AND report_date = ANY($2::date[])';
  if (ids.countryIds.length) {
    params.push(ids.countryIds);
    where += ` AND country_id = ANY($${params.length}::int[])`;
  }

  const groupCols = ['report_date'];
  const selectIds = ["to_char(report_date, 'YYYY-MM-DD') AS report_date"];
  if (kind === 'site') {
    if (hasSites) {
      params.push(ids.siteIds);
      where += ` AND site_id = ANY($${params.length}::int[])`;
    }
    // A Site / Domain breakdown never shows uncategorised grain (no site and no domain): same rule as the raw path.
    where += ' AND NOT (site_id = 0 AND domain_id = 0)';
    groupCols.push('site_id', 'domain_id');
    selectIds.push('site_id', 'domain_id');
  } else if (kind === 'app') {
    if (hasApps) {
      const expanded = expandedAppFilterValues(opts.apps);
      if (!expanded.length) return null;
      const idLike = expanded.filter((v) => /^[\w-]+(\.[\w-]+)+$/.test(v) || /^\d+$/.test(v));
      if (idLike.length) {
        params.push(idLike);
        where += ` AND app_id = ANY($${params.length}::text[])`;
      } else {
        params.push(expanded);
        where += ` AND (app_id = ANY($${params.length}::text[]) OR LOWER(app_name) = ANY($${params.length}::text[]))`;
      }
    }
    groupCols.push('app_id');
    selectIds.push('app_id');
  } else {
    groupCols.push('device_id');
    selectIds.push('device_id');
  }
  if (byCountry) {
    groupCols.push('country_id');
    selectIds.push('country_id');
  }

  const { rows } = await query(
    `SELECT ${selectIds.join(', ')},
            SUM(impressions)::float8 AS impression, SUM(revenue)::float8 AS revenue_raw, SUM(clicks)::float8 AS clicks,
            CASE WHEN SUM(impressions) > 0 THEN SUM(viewable_weight) / SUM(impressions) ELSE 0 END::float8 AS viewable_raw,
            MAX(currency) AS currency
     FROM ${table}
     WHERE ${where}
     GROUP BY ${groupCols.join(', ')}`,
    params,
    { statementTimeoutMs: 90000 }
  );
  if (!rows.length) return null;
  return finishGroupedRollupBundle(rows, startDate, endDate, opts, `reporting-${kind}-country-rollup`);
}

async function fetchReportingBundleFromDB(startDate, endDate, opts = {}) {
  const t0 = Date.now();
  // App ID filters need package↔numeric↔name aliases; warm from grain if catalog is cold.
  if ((opts.apps || []).length || opts.groupByApp) {
    try {
      const maps = loadCachedAppPackageMaps();
      if (!maps.byPackage.size && !maps.byResolvedId.size) {
        await warmAppPackageMapsBounded();
      }
    } catch (_) { /* ignore */ }
  }
  const dayCount = inclusiveDayCount(startDate, endDate);
  const hasAppsOnly = (opts.apps || []).length > 0
    && !(opts.domains || []).length
    && !(opts.sites || []).length
    && !(opts.adUnitNames || []).length;

  // Domain user whose whole assignment is apps + ad units (nothing picked in the request): answer each
  // grant from its own fast path (app rollups / ad-unit-country rollup) and add them up, instead of the
  // raw-grain web ∪ app merge. Ad units that sit inside an assigned app (name starts with the app
  // id) are already in that app's numbers, so they are left out of the ad-unit part (no double count).
  // Any part that cannot be answered quickly returns null -> fall through to the existing path.
  if (
    opts.scopeGrantSplit
    && (opts.apps || []).length
    && (opts.adUnitNames || []).length
    && !(opts.domains || []).length
    && !(opts.sites || []).length
  ) {
    try {
      const appIds = opts.apps.map((a) => String(a).trim().toLowerCase()).filter(Boolean);
      if (opts.wantsAdUnitCol) {
        // Ad Unit column: one row per ad unit, from the ad-unit rollups only. The assigned apps' own
        // units (same name prefix) are added, so an app grant still covers all of its units, and no app
        // rows are added on top (that counted the same revenue twice).
        const patterns = appIds.map((a) => `${a.replace(/[\\%_]/g, '\\$&')}%`);
        const { rows: appUnits } = await query(
          `SELECT name FROM dim_ad_unit WHERE client_id = $1::uuid AND LOWER(name) LIKE ANY($2::text[]) LIMIT 500`,
          [requireClientId(), patterns]
        );
        const names = [...new Set([...opts.adUnitNames, ...appUnits.map((r) => r.name)])];
        // Plain by-date/ad-unit report: the same rollup-backed lean path the Dashboard uses (fast on a cold disk).
        let unitOnly = null;
        if (
          dayCount <= DASHBOARD_ROLLUP_FIRST_DAYS
          && !wantsGeoTableDims(opts) && !opts.countryNames?.length && !opts.groupByDevice
          && !opts.needUnfilled && !opts.needRequests
        ) {
          unitOnly = await fetchLeanDashboardBundleFromDB(startDate, endDate, {
            ...opts, apps: [], adUnitNames: names, groupByApp: false, skipCharts: true, reportingFast: true,
          }).catch(() => null);
        }
        if (!unitOnly) {
          unitOnly = await fetchReportingBundleFromDB(startDate, endDate, {
            ...opts, scopeGrantSplit: false, wantsAdUnitCol: false, apps: [], adUnitNames: names, groupByApp: false,
            skipLeanRedirect: true,
          });
        }
        if (unitOnly) {
          logger.info(
            `Reporting scope-units ${startDate}..${endDate} rows=${unitOnly.rows?.length || 0}`
            + ` units=${names.length} in ${Date.now() - t0}ms`
          );
          return { ...unitOnly, source: 'reporting-scope-units' };
        }
      }
      const extraUnits = opts.adUnitNames.filter((n) => {
        const u = String(n).trim().toLowerCase();
        return !appIds.some((a) => u.startsWith(a));
      });
      const sub = { ...opts, scopeGrantSplit: false };
      const [appPart, unitPart] = await Promise.all([
        fetchReportingBundleFromDB(startDate, endDate, { ...sub, adUnitNames: [] }),
        extraUnits.length
          ? fetchReportingBundleFromDB(startDate, endDate, { ...sub, apps: [], adUnitNames: extraUnits, groupByApp: false })
          : Promise.resolve(undefined),
      ]);
      if (appPart && unitPart !== null) {
        const merged = unitPart ? mergeReportingBundles(unitPart, appPart, opts) : appPart;
        logger.info(
          `Reporting scope-split ${startDate}..${endDate} app=${appPart.rows?.length || 0}`
          + ` units=${unitPart ? unitPart.rows?.length || 0 : 0} (${extraUnits.length}/${opts.adUnitNames.length} extra) in ${Date.now() - t0}ms`
        );
        return { ...merged, source: 'reporting-scope-split' };
      }
    } catch (e) {
      logger.warn('Reporting scope-split failed (falling back):', e.message);
    }
  }

  // Domain user whose whole assignment is sites/domains + apps (no ad units): the web part and the app part
  // are disjoint slices (inventory_core vs app_id), so each is answered by its own fast path and added up,
  // instead of the two lean raw-grain legs of the web ∪ app branch below (27 s vs ~4 s for 2 days with country).
  if (
    opts.scopeGrantSplit
    && (opts.apps || []).length
    && ((opts.domains || []).length || (opts.sites || []).length)
    && !(opts.adUnitNames || []).length
  ) {
    try {
      const sub = { ...opts, scopeGrantSplit: false, wantsAdUnitCol: false };
      const webOpts = { ...sub, apps: [], groupByApp: false };
      // The app part is app rows only: the user's Site/Domain column belongs to the web part. Leaving
      // siteDomainColRequested on made the app part look like a site report, which skipped the app×country rollup
      // and scanned raw grain (2 minutes for a week).
      let [webPart, appPart] = await Promise.all([
        fetchReportingBundleFromDB(startDate, endDate, webOpts),
        fetchReportingBundleFromDB(startDate, endDate, {
          ...sub, domains: [], sites: [], webInventoryOr: false, groupBySite: false, groupByApp: true, tableGrain: 'app',
          siteDomainColRequested: false,
        }),
      ]);
      // A short Site/Domain range is handed to the lean path by returning null (see "no raw grain scan" below).
      // That null is "answer it elsewhere", not "no web data" — without this the site rows were dropped and only
      // the app rows came back.
      if (!webPart && appPart) {
        webPart = await fetchLeanDashboardBundleFromDB(startDate, endDate, {
          ...webOpts, skipCharts: true, reportingFast: true,
        }).catch(() => null);
      }
      if (webPart && appPart) {
        logger.info(
          `Reporting scope-split(web+app) ${startDate}..${endDate} web=${webPart.rows?.length || 0}`
          + ` app=${appPart.rows?.length || 0} in ${Date.now() - t0}ms`
        );
        return { ...mergeReportingBundles(webPart, appPart, opts), source: 'reporting-scope-split' };
      }
      // The site/domain part has no rows in the warehouse for this report (e.g. no country-level rows): the app
      // rows are the answer. Falling back ran a live GAM job ("building", minutes) that returned the same app data.
      if (appPart && !webPart) {
        logger.info(
          `Reporting scope-split(app only; no web rows) ${startDate}..${endDate} app=${appPart.rows?.length || 0}`
          + ` in ${Date.now() - t0}ms`
        );
        return { ...appPart, source: 'reporting-scope-split', partialSkipped: ['Site/Domain rows (none in the warehouse for this breakdown)'] };
      }
    } catch (e) {
      logger.warn('Reporting scope-split(web+app) failed (falling back):', e.message);
    }
  }

  // App ID only, no country/device breakdown: same app rollups the Dashboard reads (date × app),
  // instead of aggregating the app_id grain (24s for 30 days, minutes for 90). Fill rate is
  // added afterwards from rollup_fill_daily.
  // One day used to be excluded and read the raw app_id grain (10 s for 5 apps). It is only needed when the report
  // asks for fill-rate / request metrics, which the one-day grain path computes exactly.
  if (
    hasAppsOnly
    && (dayCount > 1 || !(opts.needUnfilled || opts.needRequests))
    && !wantsGeoTableDims(opts)
    && !opts.countryNames?.length
  ) {
    try {
      const rolled = await fetchAppSliceDashboardFromRollup(startDate, endDate, {
        ...opts,
        skipCharts: true,
        reportingFast: true,
      });
      if (rolled?.rows?.length) {
        logger.info(
          `Reporting app-rollup ${startDate}..${endDate} table=${rolled.rows.length} in ${Date.now() - t0}ms`
        );
        return { ...rolled, source: 'reporting-app-rollup' };
      }
    } catch (e) {
      logger.warn('Reporting app-rollup failed (falling back to grain):', e.message);
    }
  }

  // Date x Ad Unit / Country (no device / app / site-or-domain filter): rollup_unit_country_daily summed over
  // country. Without this a 7-day report scans raw grain (minutes), and a >14-day one fell into the Site/Domain
  // rollup below, which has no ad-unit grain. Falls through to the old paths when the rollup lacks a day.
  if (
    REPORTING_UNIT_ROLLUP
    && (opts.wantsAdUnitCol || opts.groupByCountry || opts.countryNames?.length)
    && !(opts.apps || []).length
    && !(opts.domains || []).length
    && !(opts.sites || []).length
    && !opts.groupByApp
    && !opts.groupByDevice
    // A Site or Domain column without an Ad Unit column needs per-site rows, which this table does not have.
    && !((opts.groupBySite || opts.siteDomainColRequested || opts.tableGrain === 'site' || opts.tableGrain === 'domain')
      && !opts.wantsAdUnitCol)
  ) {
    try {
      const unitBundle = await fetchUnitDailyRollupBundle(startDate, endDate, opts);
      if (unitBundle?.rows?.length) {
        logger.info(
          `Reporting unit-daily rollup ${startDate}..${endDate} rows=${unitBundle.rows.length} in ${Date.now() - t0}ms`
        );
        return unitBundle;
      }
    } catch (e) {
      logger.warn('Reporting unit-daily rollup failed (falling back):', e.message);
    }
  }

  // Country next to Site/Domain, App ID or Device (and Device alone): the country-grain rollups.
  if (REPORTING_COUNTRY_ROLLUP && (opts.groupByCountry || opts.countryNames?.length || opts.groupByDevice)) {
    try {
      const countryBundle = await fetchCountryGrainRollupBundle(startDate, endDate, opts);
      if (countryBundle?.rows?.length) {
        logger.info(
          `Reporting ${countryBundle.source} ${startDate}..${endDate} rows=${countryBundle.rows.length} in ${Date.now() - t0}ms`
        );
        return countryBundle;
      }
    } catch (e) {
      logger.warn('Reporting country-grain rollup failed (falling back):', e.message);
    }
  }

  // Short, unfiltered, non-geo, non-app reports (e.g. Date x Site with revenue/impressions): try the same
  // rollups the Dashboard reads before scanning raw grain (3 scans, 15-20 s cold). Only used when the rollup
  // actually covers the last day of the range and yields table rows; otherwise the raw-grain path below runs
  // unchanged. REPORTING_ROLLUP_FIRST=false switches this off.
  const rollupFirstShort = REPORTING_ROLLUP_FIRST
    && dayCount <= DASHBOARD_ROLLUP_FIRST_DAYS
    && !(opts.domains || []).length
    && !(opts.sites || []).length
    && !(opts.adUnitNames || []).length
    && !(opts.apps || []).length
    && !opts.groupByApp
    // The rollup table is Date x Site/Domain: an Ad Unit column needs the per-ad-unit rows from grain.
    && !opts.wantsAdUnitCol;

  // Long ranges: rollup KPIs + inventory Site/Domain rollups (real SITE_NAME).
  if (
    (dayCount > DASHBOARD_ROLLUP_FIRST_DAYS || rollupFirstShort)
    && !hasAppsOnly
    && !wantsGeoTableDims(opts)
    && !opts.countryNames?.length
  ) {
    try {
      const rolled = await fetchDashboardBundleFromRollups(startDate, endDate, {
        ...opts,
        skipCharts: true,
        reportingFast: true,
        skipTable: true,
      });
      // Short range: rollup must already include the end day (today may not be rolled up yet).
      const coversEndDay = dayCount > DASHBOARD_ROLLUP_FIRST_DAYS
        || (rolled?.trend || []).some((t) => t.date === endDate && ((t.earning || 0) > 0 || (t.impressions || 0) > 0));
      if (rolled && coversEndDay) {
        const tableLimit = Math.max(
          reportingTableLimit(startDate, endDate, opts.tableLimit, opts.exportAll),
          inclusiveDayCount(startDate, endDate) * 50,
          8000
        );
        const tableRows = await fetchBundleDomainTableFromRollup(
          startDate,
          endDate,
          { ...opts, preferInventoryRollup: true, groupBySite: opts.groupBySite !== false },
          tableLimit
        ).catch(() => []);
        if (!tableRows.length) {
          enqueueInventoryRollupBackfill(startDate, endDate).catch(() => {});
        }
        if (tableRows.length) {
          const entityCount = await countInventoryRollupEntities(startDate, endDate, opts);
          rolled.rows = tableRows;
          rolled.pagination = {
            ...rolled.pagination,
            returnedRows: tableRows.length,
            totalRows: tableRows.length,
            truncated: entityCount > tableRows.length
              || (rolled.grainCount || 0) > tableRows.length,
          };
          rolled.summary.totalDomains = entityCount || countAppAndWebsiteDomainsFromRows(tableRows);
          logger.info(
            `Reporting rollup+inventory ${startDate}..${endDate}`
            + ` grain≈${rolled.grainCount || 0} table=${tableRows.length} in ${Date.now() - t0}ms`
          );
          return { ...rolled, source: 'reporting-rollup+inventory-core' };
        }
        // Short ranges never answer "empty" from rollups: fall through to the raw-grain path.
        if (dayCount > DASHBOARD_ROLLUP_FIRST_DAYS) {
          rolled.rows = [];
          rolled.pagination = { ...rolled.pagination, returnedRows: 0, totalRows: 0 };
          logger.info(
            `Reporting rollup-first ${startDate}..${endDate}`
            + ` grain≈${rolled.grainCount || 0} in ${Date.now() - t0}ms`
          );
          return { ...rolled, source: 'reporting-rollup' };
        }
      }
    } catch (e) {
      logger.warn('Reporting rollup+inventory hybrid failed:', e.message);
    }
  }

  // Plain revenue/impressions by ad unit (no country/device/app, no fill-rate or request metrics): the Dashboard
  // answers this from rollup_inventory_kpi_daily in ~2 s. The inventory_core grain scan below took 100-240 s on a
  // cold cache for a few hundred rows. Return null so Reporting falls to the same lean/rollup path as the Dashboard.
  if (
    dayCount <= DASHBOARD_ROLLUP_FIRST_DAYS
    && ((opts.adUnitNames || []).length > 0 || (opts.sites || []).length > 0 || (opts.domains || []).length > 0)
    && !hasAppsOnly
    && !opts.skipLeanRedirect
    && !wantsGeoTableDims(opts)
    && !opts.countryNames?.length
    && !opts.groupByDevice
    && !opts.needRequests
  ) {
    // Fill rate / targeted impressions (opts.needUnfilled) no longer need the raw inventory_core scan: the lean path
    // adds them from site_fill_daily. That scan only holds the days inventory_core was synced for, so a fill report
    // through it returned a fraction of the days a plain report returns.
    logger.info(`Reporting ${startDate}..${endDate} -> lean/rollup path (no raw grain scan)`);
    return null;
  }

  // Short ranges: inventory_core for GAM-accurate Site/Domain (incl. Site×Country).
  // Only skip inventory_core for true country-only tables (DATE×country, no site/domain).
  const countryOnlyGeo = wantsGeoTableDims(opts)
    && !opts.groupBySite
    && !opts.groupByApp
    && !(opts.sites || []).length
    && !(opts.domains || []).length
    && (opts.tableGrain === 'country' || (!opts.tableGrain && !opts.groupBySite));
  if (
    dayCount <= DASHBOARD_ROLLUP_FIRST_DAYS
    && !hasAppsOnly
    && !(
      ((opts.apps || []).length > 0 || opts.groupByApp)
      && (
        (opts.domains || []).length > 0
        || (opts.sites || []).length > 0
        || (opts.adUnitNames || []).length > 0
        || opts.groupBySite
        || opts.tableGrain === 'site'
        || opts.tableGrain === 'domain'
      )
    )
    && !countryOnlyGeo
    && !(opts.countryNames?.length && !opts.groupBySite && !opts.groupByApp)
  ) {
    try {
      const core = await fetchInventoryCoreDashboardBundle(startDate, endDate, {
        ...opts,
        skipCharts: true,
        reportingFast: true,
        groupBySite: opts.groupBySite !== false,
      });
      if (core) {
        logger.info(
          `Reporting inventory-core ${startDate}..${endDate}`
          + ` grain≈${core.grainCount || 0} in ${Date.now() - t0}ms`
        );
        if (opts.needUnfilled && core.rows?.length) {
          await enrichUnfilledFromAppSlice(core.rows, startDate, endDate).catch((e) => {
            logger.warn('Reporting fill-rate enrich failed:', e.message);
          });
        }
        return { ...core, source: 'reporting-inventory-core' };
      }
    } catch (e) {
      logger.warn('Reporting inventory-core failed:', e.message);
    }
  }

  // Long range + geo breakdown + a narrow inventory filter (ad units / sites / domains): one
  // inventory_core scan over the whole range times out, but the same query per <=14-day window
  // is fast. Run the windows and combine them, so these reports answer from Postgres instead of
  // starting a slow background GAM job ("no rows yet").
  const narrowFilter = (opts.adUnitNames || []).length > 0
    || (opts.sites || []).length > 0
    || (opts.domains || []).length > 0;
  if (
    dayCount > DASHBOARD_ROLLUP_FIRST_DAYS
    && !hasAppsOnly
    && wantsGeoTableDims(opts)
    && narrowFilter
    // App ID next to ad units: the ad unit ids already pin the inventory, so the rollup answers it too.
    && (!((opts.apps || []).length > 0 || opts.groupByApp) || (opts.adUnitNames || []).length > 0)
  ) {
    try {
      const rolled = await fetchUnitCountryRollupBundle(startDate, endDate, opts);
      if (rolled) {
        logger.info(
          `Reporting unit-country rollup ${startDate}..${endDate} rows=${rolled.rows.length} in ${Date.now() - t0}ms`
        );
        return rolled;
      }
    } catch (e) {
      logger.warn('Reporting unit-country rollup failed (falling back to windows):', e.message);
    }
    try {
      const windows = [];
      for (let from = startDate; from <= endDate;) {
        const to = shiftYMD(from, DASHBOARD_ROLLUP_FIRST_DAYS - 1);
        windows.push([from, to < endDate ? to : endDate]);
        from = shiftYMD(windows[windows.length - 1][1], 1);
      }
      let merged = null;
      for (const [from, to] of windows) {
        const part = await fetchInventoryCoreDashboardBundle(from, to, {
          ...opts,
          skipCharts: true,
          reportingFast: true,
          groupBySite: opts.groupBySite !== false,
        });
        if (!part) continue;
        merged = merged ? mergeReportingBundles(merged, part, { ...opts, groupByCountry: false }) : part;
      }
      if (merged?.rows?.length) {
        logger.info(
          `Reporting inventory-core windows ${startDate}..${endDate}`
          + ` (${windows.length}x<=${DASHBOARD_ROLLUP_FIRST_DAYS}d) rows=${merged.rows.length} in ${Date.now() - t0}ms`
        );
        return { ...merged, source: 'reporting-inventory-core' };
      }
    } catch (e) {
      logger.warn('Reporting windowed inventory-core failed:', e.message);
    }
  }

  // Long ranges: do not fall back to id-grain scan (same timeout class as inventory_core).
  if (
    dayCount > DASHBOARD_ROLLUP_FIRST_DAYS
    && !hasAppsOnly
    && !countryOnlyGeo
    && !(opts.countryNames?.length && !opts.groupBySite && !opts.groupByApp)
  ) {
    return null;
  }

  const hasWebInv = (opts.domains || []).length > 0
    || (opts.sites || []).length > 0
    || (opts.adUnitNames || []).length > 0
    || Boolean(opts.groupBySite)
    || opts.tableGrain === 'site'
    || opts.tableGrain === 'domain';
  const hasAppInv = (opts.apps || []).length > 0 || Boolean(opts.groupByApp);

  // Site/Domain + App ID AND'd on one slice empties app×country (app_id slice has no sites).
  // Use the same Dashboard lean legs as compat-union — Reporting id-grain often nulls the
  // web leg when assigned site hosts don't resolve to dim_site ids, leaving only app_id
  // totals (Domain/Site columns show "—").
  if (hasWebInv && hasAppInv) {
    // App ID/name used only as a breakdown column (no App filter) next to an ad-unit / site /
    // domain filter: the app leg would list EVERY app and ignore those filters (thousands of
    // unrelated rows), so skip it — the web leg already returns exactly the filtered inventory.
    const appLegWanted = (opts.apps || []).length > 0
      || !((opts.adUnitNames || []).length || (opts.sites || []).length || (opts.domains || []).length);
    let webLegFailed = false;
    const [webBundle, appBundle] = await Promise.all([
      fetchLeanDashboardBundleFromDB(startDate, endDate, {
        ...opts,
        apps: [],
        groupByApp: false,
        skipCharts: true,
        reportingFast: true,
      }).catch((e) => {
        logger.warn('Reporting web lean leg failed:', e.message);
        webLegFailed = true;
        return null;
      }),
      appLegWanted ? fetchLeanDashboardBundleFromDB(startDate, endDate, {
        ...opts,
        domains: [],
        sites: [],
        adUnitNames: [],
        groupByApp: true,
        groupBySite: false,
        tableGrain: 'app',
        skipCharts: true,
        reportingFast: true,
      }).catch((e) => {
        logger.warn('Reporting app lean leg failed:', e.message);
        return null;
      }) : Promise.resolve(null),
    ]);
    const merged = mergeReportingBundles(webBundle, appBundle, opts);
    if (merged && opts.needUnfilled) {
      await enrichUnfilledFromAppSlice(merged.rows, startDate, endDate).catch((e) => {
        logger.warn('Reporting fill-rate enrich failed:', e.message);
      });
    }
    if (merged) {
      // A Site/Domain FILTER alone does not need labelled rows: when the report only asks for App columns,
      // app rows are the full answer even if none of the filtered sites has data (the site leg is then null).
      const wantsSiteOrDomain = opts.siteDomainColRequested !== undefined
        ? Boolean(opts.siteDomainColRequested)
        : Boolean(
          opts.groupBySite
          || opts.tableGrain === 'site'
          || opts.tableGrain === 'domain'
          || (opts.domains || []).length
          || (opts.sites || []).length
        );
      // Domain/Site columns need real hosts — app_id alone is not enough (shows "—").
      const hasDomainSiteLabels = (merged.rows || []).some((r) => (
        String(r.domainName || r.domain || r.gamDomain || '').trim()
        || String(r.siteUrl || r.siteName || r.gamSite || '').trim()
      ));
      // Reject label-less rows only when the web leg ERRORED. A web leg that simply found nothing (null, e.g. the
      // filtered sites have no data in the warehouse) leaves the app rows as the complete answer; falling through
      // here ran a live GAM fetch (15-25 s) that then returned "no data" anyway.
      if (wantsSiteOrDomain && (merged.rows || []).length && !hasDomainSiteLabels && webLegFailed) {
        logger.info(
          `Reporting web∪app lean incomplete ${startDate}..${endDate}`
          + ` table=${merged.rows?.length || 0} (no domain/site labels) — falling through`
        );
        return null;
      }
      logger.info(
        `Reporting web∪app lean ${startDate}..${endDate}`
        + ` table=${merged.rows?.length || 0} in ${Date.now() - t0}ms`
      );
      return { ...merged, source: 'reporting-id-grain-union' };
    }
    return null;
  }

  const idBundle = await fetchReportingIdGrainFromDB(startDate, endDate, opts, t0);
  if (idBundle?.rows?.length && opts.needUnfilled) {
    await enrichUnfilledFromAppSlice(idBundle.rows, startDate, endDate).catch((e) => {
      logger.warn('Reporting fill-rate enrich failed:', e.message);
    });
  }
  return idBundle;
}

/**
 * Fill impressions/unfilled for a set of (day, key) pairs: rollup_fill_daily first (tiny,
 * indexed), raw app_id grain only for days the fill rollup does not have yet and only on
 * short ranges, so long-range reports never scan report_grain.
 */
const FILL_GRAIN_FALLBACK_MAX_DAYS = Math.max(1, parseInt(process.env.FILL_GRAIN_FALLBACK_MAX_DAYS || '7', 10) || 7);
async function lookupFillTotals(kind, keys, startDate, endDate) {
  const clientId = requireClientId();
  const out = new Map();
  if (!keys.length) return out;
  if (kind === 'ad_unit_country') {
    // Compact id-keyed table (one indexed range read); no raw-grain fallback for country rows.
    const extras = await require('./requestRollupStore').lookupUnitCountryExtras(keys, startDate, endDate);
    for (const [k, v] of extras) {
      if (v.unfilled != null) out.set(k, { imp: v.fillImp, unfilled: v.unfilled });
    }
    return out;
  }
  // Exact day list (not BETWEEN): with equality on report_date + kind, Postgres can walk the
  // primary key straight to each (day, key) instead of scanning every row in the date range.
  const allDays = [];
  for (let d = startDate; d <= endDate; d = shiftYMD(d, 1)) allDays.push(d);
  const { rows } = await query(
    `SELECT to_char(report_date, 'YYYY-MM-DD') AS d, key, impressions AS imp, unfilled
     FROM rollup_fill_daily
     WHERE client_id = $1::uuid AND kind = $2 AND report_date = ANY($3::date[])
       AND key = ANY($4::text[])`,
    [clientId, kind, allDays, keys]
  ).catch(() => ({ rows: [] }));
  const coveredDays = new Set();
  for (const r of rows) {
    coveredDays.add(r.d);
    if (r.unfilled != null) out.set(`${r.d}|${r.key}`, { imp: Number(r.imp), unfilled: Number(r.unfilled) });
  }
  // Days the fill rollup has not built yet → grain, but only when that is a short scan.
  const { rows: dayRows } = await query(
    `SELECT to_char(d::date, 'YYYY-MM-DD') AS d FROM generate_series($1::date, $2::date, '1 day'::interval) d`,
    [startDate, endDate]
  );
  const missing = dayRows.map((r) => r.d).filter((d) => !coveredDays.has(d));
  if (!missing.length || missing.length > FILL_GRAIN_FALLBACK_MAX_DAYS) return out;
  const grainSql = kind === 'app_country'
    ? `SELECT to_char(g.report_date, 'YYYY-MM-DD') AS d, LOWER(g.app_id) || '|' || dc.name AS key,
              SUM(g.impressions)::float8 AS imp, SUM(g.unfilled)::float8 AS unfilled
       FROM report_grain g JOIN dim_country dc ON dc.id = g.country_id
       WHERE g.client_id = $1::uuid AND g.slice_key = 'app_id'
         AND g.report_date = ANY($2::date[]) AND LOWER(g.app_id) = ANY($3::text[])
       GROUP BY 1, 2 HAVING SUM(g.unfilled) IS NOT NULL`
    : kind === 'ad_unit_country'
    ? `SELECT to_char(g.report_date, 'YYYY-MM-DD') AS d, da.name || '|' || dc.name AS key,
              SUM(g.impressions)::float8 AS imp, SUM(g.unfilled)::float8 AS unfilled
       FROM report_grain g
       JOIN dim_ad_unit da ON da.id = g.ad_unit_id AND da.client_id = g.client_id
       JOIN dim_country dc ON dc.id = g.country_id
       WHERE g.client_id = $1::uuid AND g.slice_key = 'app_id'
         AND g.report_date = ANY($2::date[]) AND da.name = ANY($3::text[])
       GROUP BY 1, 2 HAVING SUM(g.unfilled) IS NOT NULL`
    : kind === 'app'
    ? `SELECT to_char(g.report_date, 'YYYY-MM-DD') AS d, LOWER(g.app_id) AS key,
              SUM(g.impressions)::float8 AS imp, SUM(g.unfilled)::float8 AS unfilled
       FROM report_grain g
       WHERE g.client_id = $1::uuid AND g.slice_key = 'app_id'
         AND g.report_date = ANY($2::date[]) AND LOWER(g.app_id) = ANY($3::text[])
       GROUP BY 1, 2 HAVING SUM(g.unfilled) IS NOT NULL`
    : `SELECT to_char(g.report_date, 'YYYY-MM-DD') AS d, da.name AS key,
              SUM(g.impressions)::float8 AS imp, SUM(g.unfilled)::float8 AS unfilled
       FROM report_grain g
       JOIN dim_ad_unit da ON da.id = g.ad_unit_id AND da.client_id = g.client_id
       WHERE g.client_id = $1::uuid AND g.slice_key = 'app_id'
         AND g.report_date = ANY($2::date[])
         AND g.ad_unit_id = ANY(ARRAY(SELECT id FROM dim_ad_unit WHERE client_id = $1::uuid AND name = ANY($3::text[])))
       GROUP BY 1, 2 HAVING SUM(g.unfilled) IS NOT NULL`;
  // Country kinds are keyed '<name>|<country>': filter grain by the name part, keep wanted pairs.
  const isCountryKind = kind.endsWith('_country');
  const wanted = new Set(keys);
  const baseKeys = isCountryKind ? [...new Set(keys.map((k) => k.split('|')[0]))] : keys;
  const { rows: g } = await query(grainSql, [clientId, missing, baseKeys]);
  for (const r of g) {
    if (isCountryKind && !wanted.has(r.key)) continue;
    out.set(`${r.d}|${r.key}`, { imp: Number(r.imp), unfilled: Number(r.unfilled) });
  }
  return out;
}

function applyFillToRow(r, hit) {
  if (!hit || !(hit.imp + hit.unfilled > 0)) return;
  const fill = +((hit.imp / (hit.imp + hit.unfilled)) * 100).toFixed(2);
  r.unfilled = hit.unfilled;
  r.fillRate = fill;
  r.metrics = {
    ...(r.metrics || {}),
    total_inventory_level_unfilled_impressions: hit.unfilled,
    total_fill_rate: fill,
    total_line_item_level_targeted_impressions: hit.imp + hit.unfilled,
  };
}

/**
 * Site / domain rows: fill rate + targeted impressions from site_fill_daily (GAM unfilled summed per ad-unit domain,
 * see scripts/sync-site-fill.js). The table is domain-keyed, so a sub-host row gets its share of the domain's unfilled
 * (its impressions over the domain's) and the domain's fill rate. Rows already scoped to the user's inventory.
 */
async function enrichSiteFill(rows = [], startDate, endDate) {
  const { rootDomainFromHost } = require('../utils/adUnit');
  const clean = (v) => String(v || '').trim().toLowerCase();
  const dayOf = (r) => String(r.date || r.report_date || '').slice(0, 10);
  // Per-row domain/country are read several times (filter, grouping, lookup, apply): compute each once.
  const rootMemo = new Map();
  const domMemo = new WeakMap();
  const domainOf = (r) => {
    let d = domMemo.get(r);
    if (d !== undefined) return d;
    const host = clean(r.siteUrl || r.gamSite || r.siteName);
    let root = '';
    if (host && host !== '—') {
      root = rootMemo.get(host);
      if (root === undefined) { root = rootDomainFromHost(host) || ''; rootMemo.set(host, root); }
    }
    d = clean(root || r.domainName || r.gamDomain);
    domMemo.set(r, d);
    return d;
  };
  const countryOf = (r) => clean(r.country);
  // A stored unfilled of 0 on a site row is not a measurement: GAM books unfilled to ad units / apps, never to a
  // SITE_NAME, so those rows would read as a 100% fill rate. Treat 0 like "unknown" and take the site fill data.
  const open = (rows || []).filter((r) => (
    (r.unfilled == null || Number(r.unfilled) === 0) && !r.device
    && !String(r.AD_UNIT_NAME || r.ad_unit_name || '').trim()
    && !(r.appId && r.appId !== '—' && r.appId !== '-' && r.appId !== '–')
    && domainOf(r) && domainOf(r) !== '—'
  ));
  if (!open.length) return 0;
  const clientId = requireClientId();
  // Rows without a Country read the site table; rows with one read the site x country table. Rows with no date
  // (a report not split by day) need range totals, so Postgres sums those: shipping every per-day row (hundreds of
  // thousands for a month of site x country) into Node took seconds. Dated rows read only their own days.
  const groups = { site: { dated: [], range: [] }, country: { dated: [], range: [] } };
  for (const r of open) groups[countryOf(r) ? 'country' : 'site'][dayOf(r) ? 'dated' : 'range'].push(r);
  const fetchFill = (kind, mode, list) => {
    if (!list.length) return Promise.resolve({ rows: [] });
    const country = kind === 'country';
    const table = country ? 'site_country_fill_daily' : 'site_fill_daily';
    const params = [clientId, startDate, endDate, [...new Set(list.map(domainOf))]];
    let countryFilter = '';
    if (country) {
      params.push([...new Set(list.map(countryOf))]);
      countryFilter = ` AND LOWER(country) = ANY($${params.length}::text[])`;
    }
    const countryCol = country ? 'LOWER(country)' : `''`;
    const sql = mode === 'dated'
      ? `SELECT to_char(report_date, 'YYYY-MM-DD') AS d, site_name, ${countryCol} AS country, impressions AS imp, unfilled
         FROM ${table}
         WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date AND site_name = ANY($4::text[])${countryFilter}`
      : `SELECT NULL AS d, site_name, ${countryCol} AS country, SUM(impressions) AS imp, SUM(unfilled) AS unfilled
         FROM ${table}
         WHERE client_id = $1::uuid AND report_date BETWEEN $2::date AND $3::date AND site_name = ANY($4::text[])${countryFilter}
         GROUP BY site_name${country ? ', LOWER(country)' : ''}`;
    return query(sql, params).catch(() => ({ rows: [] }));
  };
  const [siteDated, siteRange, countryDated, countryRange] = await Promise.all([
    fetchFill('site', 'dated', groups.site.dated),
    fetchFill('site', 'range', groups.site.range),
    fetchFill('country', 'dated', groups.country.dated),
    fetchFill('country', 'range', groups.country.range),
  ]);
  const byDay = new Map();
  const byRange = new Map();
  for (const f of [...siteDated.rows, ...countryDated.rows]) {
    byDay.set(`${f.d}|${f.site_name}|${f.country}`, { imp: Number(f.imp) || 0, unfilled: Number(f.unfilled) || 0 });
  }
  for (const f of [...siteRange.rows, ...countryRange.rows]) {
    byRange.set(`${f.site_name}|${f.country}`, { imp: Number(f.imp) || 0, unfilled: Number(f.unfilled) || 0 });
  }
  let filled = 0;
  for (const r of open) {
    const dom = domainOf(r);
    const day = dayOf(r);
    const ctry = countryOf(r);
    const hit = day ? byDay.get(`${day}|${dom}|${ctry}`) : byRange.get(`${dom}|${ctry}`);
    if (!hit || !(hit.imp + hit.unfilled > 0)) {
      // No site fill data for this row (yet): show it as unknown rather than keep the false 0 / 100%.
      if (r.unfilled != null) {
        delete r.unfilled;
        delete r.fillRate;
        if (r.metrics) {
          const {
            total_inventory_level_unfilled_impressions: _u, total_fill_rate: _f, total_line_item_level_targeted_impressions: _t,
            ...rest
          } = r.metrics;
          r.metrics = rest;
        }
      }
      continue;
    }
    const rowImp = Number(r.impression ?? r.impressions) || 0;
    const share = hit.imp > 0 && rowImp > 0 ? Math.min(1, rowImp / hit.imp) : 1;
    const unfilled = Math.round(hit.unfilled * share);
    const fill = +((hit.imp / (hit.imp + hit.unfilled)) * 100).toFixed(2);
    r.unfilled = unfilled;
    r.fillRate = fill;
    r.metrics = {
      ...(r.metrics || {}),
      total_inventory_level_unfilled_impressions: unfilled,
      total_fill_rate: fill,
      total_line_item_level_targeted_impressions: Math.round(rowImp) + unfilled,
    };
    filled += 1;
  }
  return filled;
}

/**
 * Rows from rollups / inventory_core carry no unfilled — fill app and ad-unit rows, including
 * country breakdowns (kinds app_country / ad_unit_country). Device-level rows are skipped.
 */
async function enrichUnfilledFromAppSlice(rows = [], startDate, endDate) {
  const isApp = (v) => v && v !== '—' && v !== '-' && v !== '–';
  const unitOf = (r) => String(r.AD_UNIT_NAME || r.ad_unit_name || '').trim();
  const dayOf = (r) => String(r.date || r.report_date || '').slice(0, 10);
  const countryOf = (r) => String(r.country || '').trim();
  const open = (rows || []).filter((r) => r.unfilled == null && !r.device);
  const unitRows = open.filter((r) => unitOf(r));
  const appRows = open.filter((r) => !unitOf(r) && isApp(r.appId));
  const unitKey = (r) => (countryOf(r) ? `${unitOf(r)}|${countryOf(r)}` : unitOf(r));
  const appKey = (r) => {
    const a = String(r.appId).trim().toLowerCase();
    return countryOf(r) ? `${a}|${countryOf(r)}` : a;
  };
  const keysFor = (list, keyFn, pred) => [...new Set(list.filter(pred).map(keyFn))];
  const [unitFill, unitCFill, appFill, appCFill] = await Promise.all([
    lookupFillTotals('ad_unit', keysFor(unitRows, unitKey, (r) => !countryOf(r)), startDate, endDate),
    lookupFillTotals('ad_unit_country', keysFor(unitRows, unitKey, (r) => countryOf(r)), startDate, endDate),
    lookupFillTotals('app', keysFor(appRows, appKey, (r) => !countryOf(r)), startDate, endDate),
    lookupFillTotals('app_country', keysFor(appRows, appKey, (r) => countryOf(r)), startDate, endDate),
  ]);
  for (const r of unitRows) {
    const m = countryOf(r) ? unitCFill : unitFill;
    applyFillToRow(r, m.get(`${dayOf(r)}|${unitKey(r)}`));
  }
  for (const r of appRows) {
    const m = countryOf(r) ? appCFill : appFill;
    applyFillToRow(r, m.get(`${dayOf(r)}|${appKey(r)}`));
  }
  const siteT0 = Date.now();
  const siteFilled = await enrichSiteFill(rows, startDate, endDate).catch((e) => {
    logger.warn('Site fill enrich failed:', e.message);
    return 0;
  });
  if (siteFilled) logger.info(`Site fill enrich rows=${siteFilled}/${rows.length} in ${Date.now() - siteT0}ms`);
}

/** Merge two Reporting bundles (web + app) into one table payload. */
function mergeReportingBundles(webBundle, appBundle, opts = {}) {
  if (!webBundle && !appBundle) return null;
  if (webBundle && !appBundle) return webBundle;
  if (appBundle && !webBundle) return appBundle;

  const webRows = webBundle.rows || [];
  const appRows = appBundle.rows || [];
  // Country reports: keep both legs (do not let high-revenue sites crowd out app×country).
  const limit = opts.exportAll
    ? EXPORT_ROW_LIMIT
    : opts.groupByCountry
      ? Math.min(100000, Math.max(parseInt(opts.tableLimit, 10) || 25000, 25000))
      : Math.min(15000, Math.max(parseInt(opts.tableLimit, 10) || 2500, 50));
  let rows;
  if (opts.groupByCountry && webRows.length && appRows.length) {
    const webCap = Math.min(webRows.length, Math.max(Math.floor(limit / 2), limit - appRows.length));
    const appCap = Math.min(appRows.length, limit - webCap);
    rows = [...webRows.slice(0, webCap), ...appRows.slice(0, appCap)]
      .sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0)
        || (Number(b.impression) || 0) - (Number(a.impression) || 0));
  } else {
    rows = [...webRows, ...appRows]
      .sort((a, b) => (Number(b.revenue) || 0) - (Number(a.revenue) || 0)
        || (Number(b.impression) || 0) - (Number(a.impression) || 0))
      .slice(0, limit);
  }

  const impressions = (Number(webBundle.summary?.impressions) || 0)
    + (Number(appBundle.summary?.impressions) || 0);
  const revenue = +((Number(webBundle.summary?.revenue) || 0)
    + (Number(appBundle.summary?.revenue) || 0)).toFixed(2);
  const clicks = (Number(webBundle.summary?.clicks) || 0)
    + (Number(appBundle.summary?.clicks) || 0);
  const grainCount = (Number(webBundle.grainCount) || 0)
    + (Number(appBundle.grainCount) || 0);

  const trendMap = new Map();
  for (const t of [...(webBundle.trend || []), ...(appBundle.trend || [])]) {
    const key = t.date;
    const prev = trendMap.get(key) || { date: key, earning: 0, impressions: 0 };
    prev.earning = +((prev.earning || 0) + (Number(t.earning) || Number(t.revenue) || 0)).toFixed(2);
    prev.impressions += Math.round(Number(t.impressions) || 0);
    trendMap.set(key, prev);
  }
  const trend = [...trendMap.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const viewability = webBundle.summary?.viewability || appBundle.summary?.viewability || 0;

  return {
    summary: {
      totalEarning: revenue,
      totalEarningChange: 0,
      selectRange: revenue,
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: Math.round(impressions),
      pageViewsChange: 0,
      impressions: Math.round(impressions),
      impressionsChange: 0,
      clicks: Math.round(clicks),
      clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue,
      revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability,
      viewabilityChange: 0,
      totalDomains: countAppAndWebsiteDomainsFromRows(rows),
      currency: opts.currency || webBundle.summary?.currency || appBundle.summary?.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows,
    pagination: {
      totalRows: rows.length,
      returnedRows: rows.length,
      truncated: (webRows.length + appRows.length) > rows.length || grainCount > rows.length,
      allRows: false,
      compact: true,
    },
    grainCount: grainCount || rows.length,
    source: 'reporting-id-grain-union',
  };
}

/**
 * Reporting id-grain table — inventory_core (web) or app_id slice (apps), with optional country.
 */
async function fetchReportingIdGrainFromDB(startDate, endDate, opts = {}, t0 = Date.now()) {
  if ((opts.apps || []).length) {
    try {
      const maps = loadCachedAppPackageMaps();
      if (!maps.byPackage.size && !maps.byResolvedId.size) {
        await warmAppPackageMapsBounded();
      }
    } catch (_) { /* ignore */ }
  }
  const dayCount = inclusiveDayCount(startDate, endDate);
  const clientId = requireClientId();
  const idsRaw = await resolveInventoryFilterIds(clientId, opts);
  const soft = softenUnresolvedSiteFilters(opts, idsRaw);
  const ids = soft.ids;
  const grainOpts = soft.opts;
  // Filters were provided but nothing resolved — empty result, not a full scan.
  // Domain names can still match via ad-unit / site roots when dim_domain id is missing.
  if ((grainOpts.sites || []).length && !ids.siteIds.length) return null;
  if ((grainOpts.adUnitNames || []).length && !ids.adUnitIds.length) return null;
  if ((grainOpts.countryNames || []).length && !ids.countryIds.length) return null;

  const tableLimit = reportingTableLimit(startDate, endDate, grainOpts.tableLimit, grainOpts.exportAll);

  const hasWeb = (grainOpts.domains || []).length > 0
    || (grainOpts.sites || []).length > 0
    || (grainOpts.adUnitNames || []).length > 0
    || Boolean(grainOpts.forceWebInventory)
    || Boolean(grainOpts.groupBySite)
    || grainOpts.tableGrain === 'site'
    || grainOpts.tableGrain === 'domain';
  const byCountry = Boolean(grainOpts.groupByCountry || ids.countryIds.length);
  const byDevice = Boolean(grainOpts.groupByDevice);
  const byAdUnit = Boolean(ids.adUnitIds.length || (grainOpts.adUnitNames || []).length);
  // App reports (filter or App ID/name dimensions) must use app_id slice + group by app.
  // Never AND site filters onto app_id rows — that wipes country breakdowns.
  const byApp = Boolean(
    grainOpts.groupByApp
    || ((grainOpts.apps || []).length > 0 && !hasWeb)
  );

  // Site-level tables (incl. site × country): do not GROUP BY domain_id — the same
  // SITE_NAME often has domain_id=0 and a filled domain_id across grain rows, which
  // duplicated hosts in Reporting while the UI only showed date/site/country.
  const siteGrain = !byApp && !byAdUnit && Boolean(
    grainOpts.groupBySite
    || (grainOpts.sites || []).length
    || ids.siteIds.length
  );
  // Country-wise (pre-AdX behavior): DATE × country only — do NOT expand domain×site
  // or LATERAL top-N will keep only a handful of countries.
  const countryPrimary = byCountry
    && !byApp
    && !siteGrain
    && !byAdUnit
    && !(grainOpts.domains || []).length
    && !(grainOpts.sites || []).length
    && (grainOpts.tableGrain === 'country' || (!grainOpts.tableGrain && !grainOpts.groupBySite && !grainOpts.groupByApp));

  // Full country lists need high/no truncation (GAM-like). Inventory mixes stay capped.
  const perDay = countryPrimary
    ? Math.max(250, Math.min(500, Math.ceil(tableLimit / Math.max(1, dayCount))))
    : (byCountry
      ? Math.max(120, Math.min(400, Math.ceil(tableLimit / Math.max(1, dayCount))))
      : (byApp && byCountry)
        ? Math.max(80, Math.min(300, Math.ceil(tableLimit / dayCount)))
        : Math.max(6, Math.min(40, Math.ceil(tableLimit / dayCount))));

  const params = [clientId, startDate, endDate];
  let whereCore = `g.client_id = $1::uuid AND g.slice_key = '${byApp ? 'app_id' : 'inventory_core'}'`;

  if (!byApp && (grainOpts.domains || []).length) {
    const domainNames = (grainOpts.domains || [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean);
    params.push(domainNames);
    const domIdx = params.length;
    const idClause = ids.domainIds.length
      ? (() => {
        params.push(ids.domainIds);
        return `g.domain_id = ANY($${params.length}::int[]) OR `;
      })()
      : '';
    // Also match ad-unit / site roots so mis-tagged domain_id rows still filter correctly.
    whereCore += ` AND (
      ${idClause}
      EXISTS (
        SELECT 1 FROM dim_ad_unit da
        WHERE da.id = g.ad_unit_id AND da.client_id = g.client_id
          AND LOWER(SPLIT_PART(REGEXP_REPLACE(COALESCE(da.name, ''), '\\s*\\(\\d+\\)\\s*$', ''), '_', 1))
              = ANY($${domIdx}::text[])
      )
      OR EXISTS (
        SELECT 1 FROM dim_site ds
        WHERE ds.id = g.site_id AND ds.client_id = g.client_id
          AND NULLIF(LOWER(SUBSTRING(TRIM(COALESCE(ds.name, '')) FROM '[^.]+\\.[^.]+$')), '')
              = ANY($${domIdx}::text[])
      )
    )`;
  }
  if (!byApp && ids.siteIds.length) {
    params.push(ids.siteIds);
    whereCore += ` AND g.site_id = ANY($${params.length}::int[])`;
  }
  if (!byApp && ids.adUnitIds.length) {
    params.push(ids.adUnitIds);
    whereCore += ` AND g.ad_unit_id = ANY($${params.length}::int[])`;
  }
  if (ids.countryIds.length) {
    params.push(ids.countryIds);
    whereCore += ` AND g.country_id = ANY($${params.length}::int[])`;
  }
  if ((grainOpts.apps || []).length) {
    const appFilter = appendExpandedAppFilter(params, whereCore, grainOpts.apps);
    whereCore = appFilter.whereCore;
    if (!appFilter.matched) return null;
  }
  const whereRange = `${whereCore} AND g.report_date BETWEEN $2::date AND $3::date`;
  // The per-day LATERAL join alone (`= d.day`) cannot prune partitions: Postgres then scanned every monthly
  // report_grain partition (hundreds of thousands of client rows each, 25-60 s). The fixed BETWEEN lets it prune to
  // the requested months and use the (client_id, report_date, …) index; `= d.day` still splits the rows per day.
  const whereDay = `${whereCore} AND g.report_date BETWEEN $2::date AND $3::date AND g.report_date = d.day::date`;

  const groupCols = ['g.report_date'];
  const selectIds = [`g.report_date`];
  if (countryPrimary) {
    selectIds.push(`0 AS domain_id`, `0 AS site_id`, `0 AS ad_unit_id`, `'' AS app_id`);
  } else if (byApp) {
    groupCols.push(`COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '')`);
    selectIds.push(`COALESCE(NULLIF(TRIM(g.app_id), ''), NULLIF(TRIM(g.app_name), ''), '') AS app_id`);
    selectIds.push(`0 AS domain_id`, `0 AS site_id`, `0 AS ad_unit_id`);
  } else if (siteGrain) {
    groupCols.push('g.site_id');
    selectIds.push('MAX(g.domain_id)::int AS domain_id', 'g.site_id');
    selectIds.push('0 AS ad_unit_id');
    selectIds.push(`'' AS app_id`);
  } else {
    groupCols.push('g.domain_id', 'g.site_id');
    selectIds.push('g.domain_id', 'g.site_id');
    if (byAdUnit) {
      groupCols.push('g.ad_unit_id');
      selectIds.push('g.ad_unit_id');
    } else {
      selectIds.push('0 AS ad_unit_id');
    }
    selectIds.push(`'' AS app_id`);
  }
  if (byCountry) {
    groupCols.push('g.country_id');
    selectIds.push('g.country_id');
  } else {
    selectIds.push('0 AS country_id');
  }
  if (byDevice) {
    groupCols.push('g.device_id');
    selectIds.push('g.device_id');
  } else {
    selectIds.push('0 AS device_id');
  }

  // Country reports: full GROUP BY (no per-day LATERAL top-N) so table totals match overview.
  const fullCountryTable = byCountry;
  const countryRowCap = fullCountryTable
    ? (grainOpts.exportAll ? tableLimit : Math.min(100000, Math.max(tableLimit, dayCount * 1000, 25000)))
    : tableLimit;

  const tableParams = fullCountryTable
    ? [...params, countryRowCap]
    : [...params, perDay, tableLimit];
  const perDayIdx = fullCountryTable ? -1 : tableParams.length - 1;
  const limitIdx = tableParams.length;

  const qTimes = {};
  const tq = (label) => (...args) => {
    const qs = Date.now();
    return query(...args).then((r) => { qTimes[label] = Date.now() - qs; return r; });
  };
  const [totalsRes, trendRes, entityRes, tableRes] = await Promise.all([
    tq('totals')(
      `SELECT
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions,
         COALESCE(SUM(g.revenue), 0)::float8 AS revenue,
         COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)::float8 AS viewable_weight,
         COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
         COUNT(*)::int AS row_count
       FROM report_grain g
       WHERE ${whereRange}`,
      params
    ),
    tq('trend')(
      `SELECT
         to_char(g.report_date, 'YYYY-MM-DD') AS date,
         COALESCE(SUM(g.revenue), 0)::float8 AS earning,
         COALESCE(SUM(g.impressions), 0)::float8 AS impressions
       FROM report_grain g
       WHERE ${whereRange}
       GROUP BY g.report_date
       ORDER BY g.report_date`,
      params
    ),
    tq('entity')(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT DISTINCT g.domain_id::text AS k
         FROM report_grain g
         WHERE ${whereRange}
           AND g.domain_id IS NOT NULL AND g.domain_id <> 0
         UNION
         SELECT DISTINCT LOWER(TRIM(COALESCE(NULLIF(g.app_id, ''), NULLIF(g.app_name, ''), ''))) AS k
         FROM report_grain g
         WHERE ${whereRange}
           AND NULLIF(TRIM(COALESCE(NULLIF(g.app_id, ''), NULLIF(g.app_name, ''), '')), '') IS NOT NULL
       ) entities`,
      params
    ),
    fullCountryTable
      ? tq('table')(
        `SELECT
           to_char(sub.report_date, 'YYYY-MM-DD') AS report_date,
           sub.domain_id, sub.site_id, sub.ad_unit_id,
           sub.country_id, sub.device_id, sub.app_id,
           sub.impression, sub.revenue_raw, sub.viewable_raw,
           sub.clicks, sub.unfilled, sub.currency, sub.ext_metrics
         FROM (
           SELECT
             ${selectIds.join(',\n             ')},
             COALESCE(SUM(g.impressions), 0)::float8 AS impression,
             COALESCE(SUM(g.revenue), 0)::float8 AS revenue_raw,
             CASE WHEN COALESCE(SUM(g.impressions), 0) > 0
               THEN COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)
                    / COALESCE(SUM(g.impressions), 0)
               ELSE 0
             END AS viewable_raw,
             COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
             SUM(g.unfilled)::float8 AS unfilled,
             COALESCE(MAX(g.currency), 'USD') AS currency,
             ${grainExtendedMetricSumSql('g')}
           FROM report_grain g
           WHERE ${whereRange}
           GROUP BY ${groupCols.join(', ')}
           HAVING COALESCE(SUM(g.impressions), 0) > 0
             OR COALESCE(SUM(g.revenue), 0) > 0
             OR COALESCE(SUM(NULLIF(g.metrics->>'AD_EXCHANGE_LINE_ITEM_LEVEL_IMPRESSIONS','')::double precision), 0) > 0
             OR COALESCE(SUM(NULLIF(g.metrics->>'AD_SERVER_IMPRESSIONS','')::double precision), 0) > 0
         ) sub
         ORDER BY sub.report_date ASC, sub.revenue_raw DESC, sub.impression DESC
         LIMIT $${limitIdx}`,
        tableParams
      )
      : tq('table')(
        `SELECT
           to_char(day_rows.report_date, 'YYYY-MM-DD') AS report_date,
           day_rows.domain_id, day_rows.site_id, day_rows.ad_unit_id,
           day_rows.country_id, day_rows.device_id, day_rows.app_id,
           day_rows.impression, day_rows.revenue_raw, day_rows.viewable_raw,
           day_rows.clicks, day_rows.unfilled, day_rows.currency, day_rows.ext_metrics
         FROM generate_series($2::date, $3::date, '1 day'::interval) AS d(day)
         CROSS JOIN LATERAL (
           SELECT
             ranked.*,
             ROW_NUMBER() OVER (
               ORDER BY ranked.revenue_raw DESC, ranked.impression DESC
             ) AS day_rank
           FROM (
             SELECT
               ${selectIds.join(',\n               ')},
               COALESCE(SUM(g.impressions), 0)::float8 AS impression,
               COALESCE(SUM(g.revenue), 0)::float8 AS revenue_raw,
               CASE WHEN COALESCE(SUM(g.impressions), 0) > 0
                 THEN COALESCE(SUM(COALESCE(g.impressions, 0) * COALESCE(g.viewable_pct, 0)), 0)
                      / COALESCE(SUM(g.impressions), 0)
                 ELSE 0
               END AS viewable_raw,
               COALESCE(SUM(g.clicks), 0)::float8 AS clicks,
               SUM(g.unfilled)::float8 AS unfilled,
               COALESCE(MAX(g.currency), 'USD') AS currency,
               ${grainExtendedMetricSumSql('g')}
             FROM report_grain g
             WHERE ${whereDay}
             GROUP BY ${groupCols.join(', ')}
             HAVING COALESCE(SUM(g.impressions), 0) > 0
               OR COALESCE(SUM(g.revenue), 0) > 0
               OR COALESCE(SUM(NULLIF(g.metrics->>'AD_EXCHANGE_LINE_ITEM_LEVEL_IMPRESSIONS','')::double precision), 0) > 0
               OR COALESCE(SUM(NULLIF(g.metrics->>'AD_SERVER_IMPRESSIONS','')::double precision), 0) > 0
             ORDER BY COALESCE(SUM(g.revenue), 0) DESC, COALESCE(SUM(g.impressions), 0) DESC
             LIMIT $${perDayIdx}
           ) ranked
         ) AS day_rows
         ORDER BY day_rows.day_rank ASC, day_rows.report_date DESC, day_rows.revenue_raw DESC
         LIMIT $${limitIdx}`,
        tableParams
      ),
  ]);

  const t = totalsRes.rows[0] || {};
  const grainCount = Number(t.row_count) || 0;
  const totalDomains = Number(entityRes.rows?.[0]?.n) || 0;
  const hydrateT0 = Date.now();
  const tableRows = await hydrateGrainIdRows(tableRes.rows || []);
  qTimes.hydrate = Date.now() - hydrateT0;
  if (!grainCount && !tableRows.length) return null;

  let impressions = Number(t.impressions) || 0;
  let revenue = coerceWarehouseRevenue(t.revenue, impressions);
  const viewableWeight = Number(t.viewable_weight) || 0;
  let clicks = Number(t.clicks) || 0;
  const truncated = fullCountryTable
    ? tableRows.length >= countryRowCap
    : grainCount > tableRows.length;

  // Country breakdown: overview must match table footer (no silent top-N gap).
  if (fullCountryTable && tableRows.length) {
    const tableRev = tableRows.reduce((s, r) => s + (Number(r.revenue) || 0), 0);
    const tableImp = tableRows.reduce((s, r) => s + (Number(r.impression) || 0), 0);
    const tableClicks = tableRows.reduce((s, r) => s + (Number(r.clicks) || 0), 0);
    revenue = +Number(tableRev).toFixed(2);
    impressions = Math.round(tableImp);
    clicks = Math.round(tableClicks);
  }

  const trend = (trendRes.rows || []).map((r) => {
    const imps = Math.round(Number(r.impressions) || 0);
    return {
      date: r.date,
      earning: coerceWarehouseRevenue(r.earning, imps),
      impressions: imps,
    };
  });
  const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;

  logger.info(
    `Reporting id-grain-fast ${startDate}..${endDate}`
    + ` slice=${byApp ? 'app_id' : 'inventory_core'}`
    + `${byCountry ? '+country' : ''}${fullCountryTable ? ' full' : ''}`
    + ` grain≈${grainCount} table=${tableRows.length} in ${Date.now() - t0}ms`
    + ` [totals=${qTimes.totals}ms trend=${qTimes.trend}ms entity=${qTimes.entity}ms table=${qTimes.table}ms hydrate=${qTimes.hydrate}ms]`
  );

  return {
    summary: {
      totalEarning: +Number(revenue).toFixed(2),
      totalEarningChange: 0,
      selectRange: +Number(revenue).toFixed(2),
      selectRangeChange: 0,
      last7Days: +trend.slice(-7).reduce((a, x) => a + (x.earning || 0), 0).toFixed(2),
      last7DaysChange: 0,
      pageViews: Math.round(impressions),
      pageViewsChange: 0,
      impressions: Math.round(impressions),
      impressionsChange: 0,
      clicks: Math.round(clicks),
      clicksChange: 0,
      ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
      revenue: +Number(revenue).toFixed(2),
      revenueChange: 0,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
      ecpmChange: 0,
      viewability,
      viewabilityChange: 0,
      totalDomains: totalDomains || countAppAndWebsiteDomainsFromRows(tableRows),
      currency: opts.currency || 'USD',
    },
    trend,
    charts: { revenue: [], device: [], country: [], performance: [] },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated,
      allRows: false,
      compact: true,
    },
    grainCount: fullCountryTable ? tableRows.length : (grainCount || tableRows.length),
    source: 'reporting-id-grain',
  };
}

/**
 * Dashboard miss path without shipping hundreds of thousands of grain rows:
 * SQL aggregates for KPIs/charts + a capped collapsed table payload.
 * Prefer rollups; fall back to lean grain JSONB aggregates.
 * Returns null when lean tables have no metric rows for the range.
 */
async function fetchLeanDashboardBundleFromDB(startDate, endDate, opts = {}) {
  // Soften unresolved site filters before routing — otherwise Site×Country never
  // reaches inventory_core and the web∪app compat path marks Domain/Site skipped.
  if ((opts.sites || []).length) {
    try {
      const clientId = await resolveGrainClientId();
      const sites = expandSiteHostAliases(
        (opts.sites || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
      );
      const domains = (opts.domains || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
      const ids = await resolveInventoryFilterIds(clientId, { ...opts, sites, domains });
      const soft = softenUnresolvedSiteFilters({ ...opts, sites, domains }, ids);
      opts = soft.opts;
    } catch (_) { /* keep original opts */ }
  }

  const hasWeb = (opts.domains?.length || 0)
    || (opts.sites?.length || 0)
    || (opts.adUnitNames?.length || 0)
    || Boolean(opts.forceWebInventory)
    || Boolean(opts.groupBySite)
    || opts.tableGrain === 'site'
    || opts.tableGrain === 'domain';
  const hasApp = (opts.apps?.length || 0) > 0;
  const siteKind = classifySiteHostSelection(opts.sites);
  const wantsGeo = wantsGeoTableDims(opts);
  const dayCount = inclusiveDayCount(startDate, endDate);

  // App-only filter: prefer app rollups; grain fallback has statement timeouts.
  if (hasApp && !hasWeb) {
    const appBundle = await fetchAppSliceDashboardBundle(startDate, endDate, opts);
    if (appBundle) return appBundle;
  }

  // Prefer inventory Site/Domain rollups (daily rows) for any unfiltered / domain-filtered range.
  // Site filters also use inventory rollups — channel KPI rollups lack request hosts.
  const requestSiteOnly = siteKind === 'request' && (opts.sites || []).length && !hasApp;
  if (!wantsGeo && !hasApp) {
    const wantsInvTable = dayCount > 1
      || (opts.sites || []).length
      || (opts.domains || []).length
      || opts.groupBySite
      || opts.tableGrain === 'site'
      || resolveTableRollupGroup(opts) === 'site';
    if (wantsInvTable) {
      // Site / domain filters: KPIs + daily table from inventory rollups (fast + datewise).
      if ((opts.sites || []).length || (opts.domains || []).length) {
        let invFailed = false;
        const invBundle = await fetchInventoryRollupDashboardBundle(startDate, endDate, opts).catch((e) => {
          invFailed = true;
          logger.warn(`Dashboard inventory-rollup (${dayCount}d) failed:`, e.message);
          return null;
        });
        if (invBundle?.rows?.length) return invBundle;
        // The rollup answered and covers every day: nothing matches these sites/domains. Do not fall back to the
        // raw-grain scan (100+ s) just to find that out again.
        if (!invFailed && await inventoryRollupCoversRange(startDate, endDate)) {
          logger.info(`Lean inventory-rollup ${startDate}..${endDate}: no rows for these sites/domains — skipping grain fallback`);
          return null;
        }
        if ((opts.sites || []).length) {
          enqueueInventoryRollupBackfill(startDate, endDate).catch(() => {});
        }
      } else {
        try {
          const rolled = await fetchDashboardBundleFromRollups(startDate, endDate, {
            ...opts,
            skipCharts: true,
            reportingFast: true,
            skipTable: true,
          });
          if (rolled) {
            const tableLimit = Math.max(
              reportingTableLimit(startDate, endDate, opts.tableLimit, opts.exportAll),
              dayCount * 50,
              8000
            );
            const tableRows = await fetchBundleDomainTableFromRollup(
              startDate, endDate, { ...opts, preferInventoryRollup: true }, tableLimit
            ).catch(() => []);
            if (!tableRows.length) {
              enqueueInventoryRollupBackfill(startDate, endDate).catch(() => {});
            }
            if (tableRows.length) {
              const entityCount = await countInventoryRollupEntities(startDate, endDate, opts);
              rolled.rows = tableRows;
              rolled.pagination = {
                ...rolled.pagination,
                returnedRows: tableRows.length,
                totalRows: tableRows.length,
                truncated: entityCount > tableRows.length
                  || (rolled.grainCount || 0) > tableRows.length,
              };
              rolled.summary.totalDomains = entityCount || countAppAndWebsiteDomainsFromRows(tableRows);
              rolled.source = 'rollup+inventory-core-table';
              return rolled;
            }
            if (dayCount > DASHBOARD_ROLLUP_FIRST_DAYS && !requestSiteOnly) {
              rolled.rows = [];
              rolled.pagination = { ...rolled.pagination, returnedRows: 0, totalRows: 0 };
              rolled.source = 'rollup';
              return rolled;
            }
          }
        } catch (e) {
          logger.warn(`Dashboard rollup+inventory hybrid (${dayCount}d) failed:`, e.message);
        }
      }
    }
  }

  // Site filter fallback: inventory_core daily path (no period collapse).
  if ((opts.sites || []).length && !hasApp) {
    const siteBundle = await fetchInventorySiteDashboardBundle(startDate, endDate, opts);
    if (siteKind === 'request') {
      if (siteBundle) return siteBundle;
    } else {
      const rolled = await fetchDashboardBundleFromRollups(startDate, endDate, opts).catch((e) => {
        logger.warn('Dashboard rollup (site filter) failed:', e.message);
        return null;
      });
      const merged = mergeSiteFilterBundles(rolled, siteBundle, opts.sites);
      if (merged) return merged;
      if (siteBundle) return siteBundle;
    }
  }

  // Request-style site filters must not fall back to channel rollups (totals ≠ grain-site table).
  if (requestSiteOnly) {
    return null;
  }

  // Short unfiltered fallback: inventory_core daily (if inventory rollups missed).
  // Allow Site×Country / App×Country — only skip for country-only DATE×country tables.
  const countryOnlyGeo = wantsGeo
    && !opts.groupBySite
    && !opts.groupByApp
    && !(opts.sites || []).length
    && !(opts.domains || []).length
    && (opts.tableGrain === 'country' || (!opts.tableGrain && !opts.groupBySite));
  if (!hasApp && !countryOnlyGeo && !(opts.sites || []).length && dayCount <= DASHBOARD_ROLLUP_FIRST_DAYS) {
    const useInventoryCore = (opts.domains || []).length > 0
      || opts.groupBySite
      || opts.tableGrain === 'site'
      || opts.groupByCountry
      || resolveTableRollupGroup(opts) === 'site';
    if (useInventoryCore) {
      const core = await fetchInventoryCoreDashboardBundle(startDate, endDate, opts).catch((e) => {
        logger.warn('Dashboard inventory_core bundle failed:', e.message);
        return null;
      });
      if (core) return core;
    }
  }

  if (siteKind !== 'request') {
    try {
      const rolled = await fetchDashboardBundleFromRollups(startDate, endDate, opts);
      if (rolled) return rolled;
    } catch (e) {
      logger.warn('Dashboard rollup bundle failed, falling back to grain:', e.message);
    }
  }

  // Long ranges: never full-scan report_grain (multi-minute timeouts). Rollups already tried.
  if (dayCount > DASHBOARD_ROLLUP_FIRST_DAYS && !requestSiteOnly) {
    return null;
  }

  const { typedGrainMetricSql, GRAIN_JOIN_SQL, kpiSliceFilterSql, appendGrainInventoryFilters } = require('./reportGrainStore');
  const tableLimit = Math.min(Math.max(parseInt(opts.tableLimit, 10) || 2500, 50), 5000);
  const m = typedGrainMetricSql('g');

  const params = [startDate, endDate, requireClientId()];
  let extra = ` AND g.report_date BETWEEN $1::date AND $2::date AND g.client_id = $3::uuid AND ${kpiSliceFilterSql('g')}`;
  // Typed grain has dim_* joins — never reference legacy JSONB "dimensions" here.
  extra = appendGrainInventoryFilters(params, extra, opts);
  const branches = [{ sql: `${GRAIN_JOIN_SQL} WHERE TRUE${extra}`, params }];
  if (!branches.length) return null;

  // Prefer one query per table then merge — avoids fragile param remapping.
  const runAgg = async (selectSql, orderLimit = '') => {
    const merged = [];
    for (const b of branches) {
      const { rows } = await query(
        `${selectSql} ${b.sql} ${orderLimit}`.replace(/\s+/g, ' ').trim(),
        b.params
      );
      merged.push(...rows);
    }
    return merged;
  };

  const totalsRows = await runAgg(`
    SELECT
      COALESCE(SUM(${m.impressionExpr}), 0)::float8 AS impressions,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS revenue,
      COALESCE(SUM((${m.impressionExpr}) * (${m.viewablePctExpr})), 0)::float8 AS viewable_weight,
      COALESCE(SUM(${m.clickExpr}), 0)::float8 AS clicks,
      COUNT(*)::int AS row_count
  `);
  let impressions = 0;
  let revenue = 0;
  let viewableWeight = 0;
  let clicks = 0;
  let grainCount = 0;
  for (const t of totalsRows) {
    impressions += Number(t.impressions) || 0;
    revenue += Number(t.revenue) || 0;
    viewableWeight += Number(t.viewable_weight) || 0;
    clicks += Number(t.clicks) || 0;
    grainCount += Number(t.row_count) || 0;
  }
  if (!grainCount || (impressions <= 0 && revenue <= 0)) return null;

  const trendRaw = await runAgg(`
    SELECT
      to_char(g.report_date, 'YYYY-MM-DD') AS date,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS earning,
      COALESCE(SUM(${m.impressionExpr}), 0)::float8 AS impressions
    `, 'GROUP BY g.report_date');
  const trendMap = new Map();
  for (const r of trendRaw) {
    const date = r.date;
    const prev = trendMap.get(date) || { date, earning: 0, impressions: 0 };
    prev.earning += Number(r.earning) || 0;
    prev.impressions += Number(r.impressions) || 0;
    trendMap.set(date, prev);
  }
  const trend = Array.from(trendMap.values())
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((t) => ({
      date: t.date,
      earning: +Number(t.earning).toFixed(2),
      impressions: Math.round(t.impressions),
    }));

  const mergeNamed = (rows, nameKey = 'name') => {
    const map = new Map();
    for (const r of rows) {
      const name = String(r[nameKey] || r.name || '').trim();
      if (!name) continue;
      const value = Number(r.value) || 0;
      if (value <= 0) continue;
      map.set(name, (map.get(name) || 0) + value);
    }
    return Array.from(map.entries())
      .map(([name, value]) => ({ name, value: +Number(value).toFixed(2) }))
      .sort((a, b) => b.value - a.value);
  };

  const domainRaw = await runAgg(`
    SELECT
      NULLIF(TRIM(${m.domainExpr}), '') AS name,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS value
    `, `GROUP BY 1 HAVING NULLIF(TRIM(${m.domainExpr}), '') IS NOT NULL`);
  let revenueShare = mergeNamed(domainRaw).slice(0, 10);

  const deviceRaw = await runAgg(`
    SELECT
      NULLIF(TRIM(${m.deviceExpr}), '') AS name,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS value
    `, `GROUP BY 1 HAVING NULLIF(TRIM(${m.deviceExpr}), '') IS NOT NULL`);
  const deviceMap = new Map();
  for (const r of deviceRaw) {
    const bucket = friendlyDeviceBucket(r.name);
    if (!bucket) continue;
    const value = Number(r.value) || 0;
    if (value <= 0) continue;
    deviceMap.set(bucket, (deviceMap.get(bucket) || 0) + value);
  }
  const deviceShare = Array.from(deviceMap.entries())
    .map(([name, value]) => ({ name, value: +Number(value).toFixed(2) }))
    .sort((a, b) => b.value - a.value);

  const countryRaw = await runAgg(`
    SELECT
      NULLIF(TRIM(${m.countryExpr}), '') AS name,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS value
    `, `GROUP BY 1 HAVING NULLIF(TRIM(${m.countryExpr}), '') IS NOT NULL`);
  const countryShare = mergeNamed(countryRaw).slice(0, 10);

  const perfRaw = await runAgg(`
    SELECT
      NULLIF(TRIM(${m.adUnitExpr}), '') AS name,
      COALESCE(SUM(${m.revenueExpr}), 0)::float8 AS revenue,
      COALESCE(SUM(${m.impressionExpr}), 0)::float8 AS impressions
    `, `GROUP BY 1 HAVING NULLIF(TRIM(${m.adUnitExpr}), '') IS NOT NULL`);
  const perfMap = new Map();
  for (const r of perfRaw) {
    const name = String(r.name || '').trim();
    if (!name) continue;
    const prev = perfMap.get(name) || { name, revenue: 0, impressions: 0 };
    prev.revenue += Number(r.revenue) || 0;
    prev.impressions += Number(r.impressions) || 0;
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

  const tableRows = await fetchBundleTableRows(startDate, endDate, opts, tableLimit);

  const viewability = impressions > 0 ? +(viewableWeight / impressions).toFixed(1) : 0;
  const summary = {
    totalEarning: +Number(revenue).toFixed(2),
    totalEarningChange: 0,
    selectRange: +Number(revenue).toFixed(2),
    selectRangeChange: 0,
    last7Days: +trend.slice(-7).reduce((a, t) => a + (t.earning || 0), 0).toFixed(2),
    last7DaysChange: 0,
    pageViews: Math.round(impressions),
    pageViewsChange: 0,
    impressions: Math.round(impressions),
    impressionsChange: 0,
    clicks: Math.round(clicks),
    clicksChange: 0,
    ctr: impressions > 0 ? +((clicks / impressions) * 100).toFixed(4) : 0,
    revenue: +Number(revenue).toFixed(2),
    revenueChange: 0,
    ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
    ecpmChange: 0,
    viewability,
    viewabilityChange: 0,
    currency: opts.currency || 'USD',
  };

  // If caller asked to restrict domain share to a selection of names:
  const selectedDomains = (opts.selectedDomains || [])
    .map((d) => String(d || '').trim())
    .filter(Boolean);
  if (selectedDomains.length > 0 && selectedDomains.length < 10 && !selectedDomains.includes('__ALL__')) {
    const by = new Map(revenueShare.map((x) => [x.name.toLowerCase(), x]));
    revenueShare = selectedDomains.map((sel) => {
      const hit = by.get(sel.toLowerCase());
      return { name: hit?.name || sel, value: hit?.value || 0 };
    });
  }

  return {
    summary,
    trend,
    charts: {
      revenue: revenueShare,
      device: deviceShare,
      country: countryShare,
      performance,
    },
    rows: tableRows,
    pagination: {
      totalRows: tableRows.length,
      returnedRows: tableRows.length,
      truncated: grainCount > tableRows.length,
      allRows: false,
      compact: true,
    },
    grainCount,
    source: 'grain',
  };
}

function shiftDate(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function normalizeGAMRows(rawRows, currency = 'USD', sliceKey = '') {
  return rawRows.map((row) => {
    const dimensions = {};
    const metrics = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === '__slice_key') continue;
      if (k.startsWith('Dimension.')) {
        dimensions[k.replace('Dimension.', '')] = v;
      } else if (k.startsWith('Column.')) {
        const api = k.replace('Column.', '');
        metrics[api] = parseGamMetricValue(api, v);
      }
    }
    const report_date = dimensions.DATE || dimensions.date || todayInTZ();
    if (dimensions.COUNTRY_NAME) {
      dimensions.country_name = dimensions.COUNTRY_NAME;
      dimensions.country = dimensions.COUNTRY_NAME;
    }
    if (dimensions.DEVICE_CATEGORY_NAME) {
      dimensions.device_category_name = dimensions.DEVICE_CATEGORY_NAME;
      dimensions.device = dimensions.DEVICE_CATEGORY_NAME;
    }
    if (dimensions.MOBILE_APP_NAME) {
      dimensions.mobile_app_name = dimensions.MOBILE_APP_NAME;
      dimensions.appName = dimensions.MOBILE_APP_NAME;
    }
    if (dimensions.MOBILE_APP_RESOLVED_ID) {
      dimensions.mobile_app_resolved_id = dimensions.MOBILE_APP_RESOLVED_ID;
      dimensions.appId = dimensions.MOBILE_APP_RESOLVED_ID;
    }
    // Always attach inventory filter fields (domain / site URL / ad unit / app).
    const { dimensions: enriched } = attachInventoryDimensions(dimensions);
    const sk = sliceKey || row.__slice_key || '';
    return { report_date, dimensions: enriched, metrics, currency, slice_key: sk };
  });
}

/**
 * Lean warehouse sync: pull compatible dim slices (always keep country + device +
 * app/site/domain where GAM allows). Shrink metrics before dropping rich dims.
 */
function buildSyncReportXML(dimensions, metrics, buildDateXML, startDate, endDate) {
  const dimXML = dimensions.map((d) => `<dimensions>${d}</dimensions>`).join('\n    ');
  const cols = (metrics && metrics.length) ? metrics : UNIFIED_GRAIN_METRICS;
  const colXML = cols.map((c) => `<columns>${c}</columns>`).join('\n    ');
  return `
    ${dimXML}
    ${colXML}
    ${buildDateXML(startDate, endDate)}
    <dateRangeType>CUSTOM_DATE</dateRangeType>`;
}

function metricAttemptKey(metrics) {
  return (metrics || []).join(',');
}

/**
 * Lean / extended GAM pull for one dim slice.
 *   - default: SAFE Totals only (hourly Dashboard path)
 *   - opts.extendedOnly: AdX + Ad Server + Active View batches only (merge into metrics)
 */
async function pullLeanSlice(dims, label, token, buildDateXML, startDate, endDate, onBatch, opts = {}) {
  const { runReportAndDownload } = require('../gam/reportTransport');
  const stream = typeof onBatch === 'function';
  const seen = new Set();
  let lastErr;
  let primaryResult = null;
  const extendedOnly = opts.extendedOnly === true;

  if (!extendedOnly) {
    const metricAttempts = getMetricAttemptsForSlice(label);
    for (const metrics of metricAttempts) {
      const key = metricAttemptKey(metrics);
      if (!metrics.length || seen.has(key)) continue;
      seen.add(key);
      try {
        const xml = buildSyncReportXML(dims, metrics, buildDateXML, startDate, endDate);
        const raw = await runReportAndDownload(xml, token, stream ? { onBatch } : {});
        if (stream) {
          const count = Number(raw?.count) || 0;
          if (count > 0) {
            logger.info(
              `GAM lean slice ${label} OK dims=[${dims.join(', ')}] metrics=${metrics.length}`
              + ` rows=${count} range=${startDate}..${endDate} (streamed)`
            );
            return { streamed: true, count, dims, metrics };
          }
          logger.warn(`GAM lean slice ${label} returned 0 rows (metrics=${metrics.length})`);
          continue;
        }
        if (Array.isArray(raw) && raw.length) {
          logger.info(
            `GAM lean slice ${label} OK dims=[${dims.join(', ')}] metrics=${metrics.length}`
            + ` rows=${raw.length} range=${startDate}..${endDate}`
          );
          return raw;
        }
        logger.warn(`GAM lean slice ${label} returned 0 rows (metrics=${metrics.length})`);
      } catch (err) {
        lastErr = err;
        logger.warn(
          `GAM lean slice ${label} failed dims=[${dims.join(', ')}] metrics=${metrics.length}: ${err.message}`
        );
      }
    }
    if (lastErr) {
      logger.warn(`GAM lean slice ${label} exhausted metric fallbacks: ${lastErr.message}`);
    }
    return null;
  }

  const extras = getSupplementalMetricBatchesForSlice(label);
  let extraRows = 0;
  let anyOk = false;
  for (const batch of extras) {
    const metrics = batch.metrics || [];
    const key = `extra:${metricAttemptKey(metrics)}`;
    if (!metrics.length || seen.has(key)) continue;
    seen.add(key);
    try {
      const xml = buildSyncReportXML(dims, metrics, buildDateXML, startDate, endDate);
      const raw = await runReportAndDownload(xml, token, stream ? { onBatch } : {});
      if (stream) {
        const count = Number(raw?.count) || 0;
        if (count > 0) {
          extraRows += count;
          anyOk = true;
          logger.info(
            `GAM extended slice ${label}/${batch.key} OK metrics=${metrics.length} rows=${count}`
          );
        }
        continue;
      }
      if (Array.isArray(raw) && raw.length) {
        extraRows += raw.length;
        anyOk = true;
        if (Array.isArray(primaryResult)) primaryResult = primaryResult.concat(raw);
        else primaryResult = raw;
        logger.info(
          `GAM extended slice ${label}/${batch.key} OK metrics=${metrics.length} rows=${raw.length}`
        );
      }
    } catch (err) {
      logger.warn(
        `GAM extended slice ${label}/${batch.key} skipped: ${String(err.message || err).slice(0, 140)}`
      );
    }
  }
  if (extraRows > 0) {
    logger.info(`GAM extended slice ${label} merged ≈${extraRows} row(s)`);
  }
  if (stream) return anyOk ? { streamed: true, count: extraRows, dims, metrics: [] } : null;
  return primaryResult;
}

/**
 * Fetch lean warehouse rows for a date range.
 * Runs each LEAN_SYNC_DIM_SLICES pull (country + device always retained).
 * When onBatch is provided, streams each successful slice into the callback.
 * Non-stream mode concatenates rows (for small range-fetch callers).
 */
async function fetchFromGAM(startDate, endDate, onBatch, opts = {}) {
  const { getToken, buildDateXML } = require('../gam/reportTransport');
  const token = await getToken();
  const stream = typeof onBatch === 'function';
  let okSlices = 0;
  let totalRows = 0;
  const collected = [];
  const succeededSlices = [];
  let lastErr;
  let slices = Array.isArray(opts.sliceKeys) && opts.sliceKeys.length
    ? LEAN_SYNC_DIM_SLICES.filter((s) => opts.sliceKeys.includes(s.key))
    : [...LEAN_SYNC_DIM_SLICES];
  if (opts.extendedOnly) {
    slices = slices.filter((s) => s.key !== 'network_kpi');
  }
  const yieldOnTodayPriority = opts.yieldOnTodayPriority === true;
  const { assertNotTodayPriority } = yieldOnTodayPriority
    ? require('./syncPriorityGate')
    : { assertNotTodayPriority: null };

  for (const slice of slices) {
    if (assertNotTodayPriority) {
      await assertNotTodayPriority(opts.syncType || 'backfill');
    }
    try {
      const sliceOnBatch = stream && onBatch
        ? async (rawChunk) => onBatch(rawChunk, slice.key)
        : onBatch;
      const got = await pullLeanSlice(
        slice.dims,
        slice.key,
        token,
        buildDateXML,
        startDate,
        endDate,
        sliceOnBatch,
        opts
      );
      if (!got) continue;
      okSlices += 1;
      succeededSlices.push(slice.key);
      if (stream) {
        totalRows += Number(got.count) || 0;
      } else if (Array.isArray(got)) {
        for (let i = 0; i < got.length; i++) {
          collected.push({ __slice_key: slice.key, ...got[i] });
        }
        totalRows += got.length;
      }
    } catch (err) {
      if (err?.yieldToToday) throw err;
      lastErr = err;
      logger.warn(`GAM lean slice ${slice.key} error: ${err.message}`);
    }
  }

  if (!okSlices) {
    throw lastErr || new Error(
      opts.kpiOnly
        ? 'GAM network_kpi sync failed'
        : 'GAM lean sync failed for all rich dimension slices (country/device/app).'
    );
  }

  logger.info(
    `GAM lean sync ${startDate}..${endDate}: ${okSlices}/${slices.length}`
    + ` slices ok [${succeededSlices.join(',')}], rows≈${totalRows}${stream ? ' (streamed)' : ''}`
    + (opts.kpiOnly ? ' (network_kpi only)' : '')
  );

  if (stream) return { streamed: true, count: totalRows, succeededSlices };
  return Object.assign(collected, { succeededSlices });
}

function listSyncWindows(startDate, endDate, opts = {}) {
  const maxDays = Math.max(1, parseInt(process.env.GAM_SYNC_MAX_DAYS || '7', 10) || 7);
  if (opts.oldestFirst) {
    return listDateWindowsOldestFirst(startDate, endDate, maxDays);
  }
  return listDateWindowsNewestFirst(startDate, endDate, maxDays);
}

/**
 * Stream GAM CSV → upsert in batches. Never holds a month of grain rows in heap.
 */
async function streamSyncFromGAM(startDate, endDate, syncType = 'sync-backfill', opts = {}) {
  const currency = process.env.GAM_CURRENCY || 'USD';
  const syncStartedAt = new Date();
  let total = 0;
  let grainCount = 0;
  const touchedDates = new Set();
  const kpiOnly = opts.kpiOnly === true || syncType === 'sync-network-kpi';
  const extendedOnly = opts.extendedOnly === true || syncType === 'sync-extended';
  const today = await networkToday();
  // Historical fills must yield mid-run when hourly today-priority turns on.
  // Extended metrics also yield so hourly Totals stay first.
  // Yesterday's sync-day is allowed to start inside the window (syncPriorityGate), so it must be allowed to finish:
  // yielding here left the day that just closed with a partial snapshot. A network_kpi pull is one tiny report.
  const isRecentDay = startDate === endDate && (startDate === today || startDate === shiftYMD(today, -1));
  const yieldOnTodayPriority = !kpiOnly
    && syncType !== 'sync-today'
    && !(syncType === 'sync-day' && isRecentDay);
  const fetchOpts = {
    ...(kpiOnly ? { kpiOnly: true, sliceKeys: ['network_kpi'] } : {}),
    ...(extendedOnly ? { extendedOnly: true } : {}),
    yieldOnTodayPriority,
    syncType,
  };

  const result = await fetchFromGAM(startDate, endDate, async (rawChunk, sliceKey) => {
    if (!rawChunk?.length) return;
    const normalized = normalizeGAMRows(rawChunk, currency, sliceKey);
    const n = await insertRowsInto('report_grain', normalized, `${syncType}:${startDate}`);
    grainCount += n;
    total += normalized.length;
    for (const row of normalized) {
      const day = toYmd(row.report_date);
      if (day) touchedDates.add(day);
    }
  }, fetchOpts);

  const count = Number(result?.count) || total;
  const succeededSlices = Array.isArray(result?.succeededSlices)
    ? result.succeededSlices
    : [];
  const dates = [...touchedDates];
  if (kpiOnly && startDate && startDate === endDate && !dates.includes(startDate)) {
    dates.push(startDate);
  }
  if (dates.length) {
    // Extended-only merges metrics into existing grain — never delete Totals rows.
    // Partial lean sync: only stale-delete slices that actually refreshed this run.
    // Never wipe inventory_core / app_id because only network_kpi completed.
    if (!kpiOnly && !extendedOnly) {
      if (!succeededSlices.length) {
        logger.warn(`[${syncType}] stale grain cleanup skipped — no succeeded slices tracked`);
      } else {
        if (!CRITICAL_LEAN_SLICES.every((k) => succeededSlices.includes(k))) {
          logger.warn(
            `[${syncType}] partial lean sync (${succeededSlices.join(',')})`
            + ' — stale-delete limited to refreshed slices only (preserving Country/Site/App grain)'
          );
        }
        try {
          await deleteStaleGrain(dates, syncStartedAt, succeededSlices);
        } catch (e) {
          logger.warn(`[${syncType}] stale grain cleanup skipped:`, e.message);
        }
      }
      try {
        await deleteThinGrainRows(dates);
      } catch (e) {
        logger.warn(`[${syncType}] thin-row cleanup skipped:`, e.message);
      }
      try {
        await rebuildRollupsForDates(dates, syncType);
      } catch (e) {
        logger.warn(`[${syncType}] rollup rebuild skipped:`, e.message);
      }
    }
    if (!extendedOnly) {
      try {
        const { rebuildNetworkRollupsFromGrain } = require('./networkRollupStore');
        await rebuildNetworkRollupsFromGrain(dates, syncType);
      } catch (e) {
        logger.warn(`[${syncType}] network rollup rebuild skipped:`, e.message);
      }
    }
  }
  await invalidateCacheForDate(endDate);
  logger.info(
    `[${syncType}] ${startDate}..${endDate} streamed rows≈${count} → report_grain=${grainCount}`
    + (kpiOnly ? ' (network_kpi only)' : '')
    + (extendedOnly ? ' (extended AdX/AdServer/ActiveView)' : '')
  );
  return grainCount;
}

const RICH_DIM_SQL = `(
  (dimensions ? 'COUNTRY_NAME' OR dimensions ? 'country_name' OR dimensions ? 'country')
  AND
  (dimensions ? 'DEVICE_CATEGORY_NAME' OR dimensions ? 'device_category_name' OR dimensions ? 'device')
)`;

async function tableHasCountryAndDevice(table) {
  if (table !== 'report_daily' && table !== 'report_present') {
    throw new Error(`Unsupported report table: ${table}`);
  }
  try {
    const { rows } = await query(
      `SELECT 1 AS ok
       FROM ${table}
       WHERE ${RICH_DIM_SQL}
       LIMIT 1`
    );
    return rows.length > 0;
  } catch (e) {
    logger.warn(`${table} country/device check failed:`, e.message);
    return false;
  }
}

/** True when historical rows already carry country + device dimensions. */
async function dailyHasCountryAndDevice() {
  const { rows } = await query(
    `SELECT 1 AS ok FROM report_grain g
     WHERE g.country_id <> 0 AND g.device_id <> 0 LIMIT 1`
  );
  return rows.length > 0;
}

async function presentHasCountryAndDevice() {
  const today = await networkToday();
  return grainHasRichDimsForDate(today);
}

/** Days with no verified network KPI rollup (cent-exact completeness). */
async function listMissingGrainDates(startDate, endDate) {
  const clientId = requireClientId();
  const { rows } = await query(
    `WITH days AS (
       SELECT d::date AS d
       FROM generate_series($2::date, $3::date, '1 day'::interval) AS d
     )
     SELECT to_char(days.d, 'YYYY-MM-DD') AS report_date
     FROM days
     LEFT JOIN rollup_network_daily n
       ON n.client_id = $1::uuid AND n.report_date = days.d
     WHERE n.report_date IS NULL
        OR (COALESCE(n.impressions, 0) > 0 AND COALESCE(n.revenue, 0) <= 0)
        OR n.reconciled_at IS NULL
        OR (n.gam_revenue IS NOT NULL
            AND ABS(ROUND(n.revenue::numeric, 2) - ROUND(n.gam_revenue::numeric, 2)) >= 0.01)
     ORDER BY 1`,
    [clientId, startDate, endDate]
  );
  return rows.map((r) => r.report_date);
}

/** Pull GAM for each day missing canonical KPI grain in range (oldest first). */
async function fillMissingGrainDates(startDate, endDate, syncType = 'fill-gaps') {
  const missing = await listMissingGrainDates(startDate, endDate);
  if (!missing.length) {
    logger.info(`[${syncType}] No missing grain days in ${startDate}..${endDate}`);
    return 0;
  }
  logger.info(
    `[${syncType}] Filling ${missing.length} missing day(s) in ${startDate}..${endDate}`
    + ` (${missing[0]} → ${missing[missing.length - 1]})`
  );

  // Batch consecutive missing days into windows (oldest first) — faster than 1 GAM report/day.
  const maxDays = Math.max(1, parseInt(process.env.GAM_SYNC_MAX_DAYS || '7', 10) || 7);
  const windows = [];
  let runStart = missing[0];
  let runEnd = missing[0];
  for (let i = 1; i < missing.length; i += 1) {
    const prev = missing[i - 1];
    const cur = missing[i];
    const nextOfPrev = shiftDate(prev, 1);
    const span = daysBetweenYmd(runStart, cur) + 1;
    if (cur === nextOfPrev && span <= maxDays) {
      runEnd = cur;
    } else {
      windows.push({ startDate: runStart, endDate: runEnd });
      runStart = cur;
      runEnd = cur;
    }
  }
  windows.push({ startDate: runStart, endDate: runEnd });

  let total = 0;
  const { assertNotTodayPriority } = require('./syncPriorityGate');
  for (const win of windows) {
    // Hourly today-priority: stop between windows so sync-today can run; resume later
    // re-scans missing days (already-written days stay filled).
    await assertNotTodayPriority(syncType);
    try {
      total += await streamSyncFromGAM(win.startDate, win.endDate, syncType);
    } catch (e) {
      if (e?.yieldToToday) throw e;
      logger.warn(
        `[${syncType}] Window ${win.startDate}..${win.endDate} failed, falling back day-by-day: ${e.message}`
      );
      let cursor = win.startDate;
      while (cursor <= win.endDate) {
        await assertNotTodayPriority(syncType);
        try {
          total += await streamSyncFromGAM(cursor, cursor, syncType);
        } catch (dayErr) {
          if (dayErr?.yieldToToday) throw dayErr;
          logger.warn(`[${syncType}] Failed to sync ${cursor}:`, dayErr.message);
        }
        cursor = shiftDate(cursor, 1);
      }
    }
  }
  return total;
}

function daysBetweenYmd(a, b) {
  const ms = new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`);
  return Math.round(ms / 86400000);
}

async function listDatesMissingRichDims(startDate, endDate) {
  const cutoff = archiveService.getArchiveCutoff();
  const clientId = requireClientId();
  let missing = [];

  const hotStart = startDate >= cutoff ? startDate : cutoff;
  const hotEnd = endDate;
  if (hotStart <= hotEnd) {
    try {
      missing = missing.concat(await listGrainDatesMissingRichDims(hotStart, hotEnd));
    } catch (e) {
      logger.warn('listGrainDatesMissingRichDims failed:', e.message);
    }
  }

  const coldEnd = endDate < cutoff ? endDate : archiveService.splitDateRange(startDate, endDate).coldEnd;
  if (startDate < cutoff && coldEnd && startDate <= coldEnd && archiveService.isArchiveEnabled()) {
    let cursor = startDate;
    while (cursor <= coldEnd) {
      const archived = await archiveService.isDayFullyArchived(clientId, cursor);
      if (!archived) missing.push(cursor);
      cursor = shiftDate(cursor, 1);
    }
  }

  return [...new Set(missing)].sort();
}

async function hasCompleteDbCoverage(startDate, endDate) {
  if (!startDate || !endDate || startDate > endDate) return false;
  const missing = await listDatesMissingRichDims(startDate, endDate);
  return missing.length === 0;
}

/**
 * Day coverage for a range — used so the UI can show August while July still builds.
 */
async function getRangeCoverage(startDate, endDate) {
  if (!startDate || !endDate || startDate > endDate) {
    return {
      totalDays: 0,
      coveredDays: 0,
      missingDays: 0,
      missingDates: [],
      complete: false,
      revenueConfidence: 'none',
    };
  }
  const { getNetworkRangeCoverage } = require('./gamReconciliationService');
  const coverage = await getNetworkRangeCoverage(startDate, endDate);
  const today = todayInTZ();
  return {
    ...coverage,
    newestFilled: coverage.complete
      ? (endDate < today ? endDate : shiftDate(today, -1))
      : null,
  };
}

/**
 * Pull a date range from GAM in small windows (newest first)
 * and stream each window into report_present / report_daily.
 */
async function syncDateRangeFromGAM(startDate, endDate, syncType = 'sync-backfill') {
  const windows = listSyncWindows(startDate, endDate);
  if (!windows.length) return 0;
  let total = 0;
  for (const win of windows) {
    total += await streamSyncFromGAM(win.startDate, win.endDate, syncType);
  }
  return total;
}

/**
 * Ensure every day in [startDate, endDate] has KPI grain — full month completeness.
 * Prefer missing-day fill (oldest first) so early-month gaps are not left until last.
 * Verifies coverage and retries once; does not stop after only scraping month-end windows.
 */
async function syncCompleteDateRangeFromGAM(startDate, endDate, syncType = 'sync-backfill') {
  if (!startDate || !endDate || startDate > endDate) return 0;

  let missing = await listMissingGrainDates(startDate, endDate);
  if (!missing.length) {
    logger.info(`[${syncType}] Range ${startDate}..${endDate} already complete — skip`);
    return 0;
  }

  logger.info(
    `[${syncType}] Completing ${startDate}..${endDate}: ${missing.length} missing day(s)`
    + ` (oldest ${missing[0]}, newest ${missing[missing.length - 1]})`
  );

  const { assertNotTodayPriority } = require('./syncPriorityGate');
  await assertNotTodayPriority(syncType);
  let total = await fillMissingGrainDates(startDate, endDate, syncType);

  missing = await listMissingGrainDates(startDate, endDate);
  if (missing.length) {
    logger.warn(
      `[${syncType}] ${missing.length} day(s) still missing after fill —`
      + ` window-sync oldest-first ${missing[0]}..${missing[missing.length - 1]}`
    );
    const windows = listSyncWindows(missing[0], missing[missing.length - 1], { oldestFirst: true });
    for (const win of windows) {
      await assertNotTodayPriority(syncType);
      try {
        total += await streamSyncFromGAM(win.startDate, win.endDate, syncType);
      } catch (e) {
        if (e?.yieldToToday) throw e;
        logger.warn(`[${syncType}] Window ${win.startDate}..${win.endDate} failed: ${e.message}`);
      }
    }
    await assertNotTodayPriority(syncType);
    total += await fillMissingGrainDates(startDate, endDate, `${syncType}:gap-retry`);
    missing = await listMissingGrainDates(startDate, endDate);
  }

  if (missing.length) {
    logger.warn(
      `[${syncType}] INCOMPLETE ${startDate}..${endDate}: ${missing.length} day(s) still missing`
      + ` (${missing[0]} → ${missing[missing.length - 1]})`
    );
  } else {
    logger.info(`[${syncType}] COMPLETE ${startDate}..${endDate} — all days have KPI grain`);
  }
  return total;
}

async function syncOneGamRange(startDate, endDate, syncType) {
  return streamSyncFromGAM(startDate, endDate, syncType);
}

/**
 * Invalidate Redis cache keys that cover a given date.
 * Called after every upsert so the next API hit reloads from Postgres → Redis.
 */
async function invalidateCacheForDate(date) {
  const exact = [
    tenantKey(`report:rows:${date}:${date}`),
    tenantKey(`overview:${date}`),
    tenantKey(`detailed:${date}:${date}`),
  ];
  if (date === todayInTZ()) exact.push(tenantKey('overview:today'));
  await redisDel(...exact);

  // Date-scoped patterns only — never SCAN global report_*_resp_v*_ (burned Upstash 500k cmds).
  const patterns = [
    tenantKey(`report:rows:${date}:*`),
    tenantKey(`report:rows:*:${date}`),
    tenantKey(`report_dashboard_raw_${date}_*`),
    tenantKey(`report_dashboard_raw_v2_${date}_*`),
    tenantKey(`report_dashboard_full_${date}_*`),
    tenantKey(`report_detailed_raw_${date}_*`),
    tenantKey(`report_domain_user_${date}_*`),
    tenantKey(`report_programmatic_${date}_*`),
  ];
  let scanned = 0;
  for (const pattern of patterns) {
    scanned += await redisDelByPattern(pattern, { maxRounds: 4 });
  }
  // Response caches embed cache:gen — bumping invalidates without SCAN.
  const gen = await bumpCacheGeneration(tenantKey(''));
  logger.info(`Cache invalidated for ${date}: exact=${exact.length} scanned=${scanned} gen=${gen}`);
}

async function logSync(syncType, status, rowsUpserted = 0, errorMsg = null) {
  try {
    const rows = Number.isFinite(Number(rowsUpserted)) ? Math.round(Number(rowsUpserted)) : 0;
    await query(
      `INSERT INTO sync_log (client_id, sync_type, finished_at, status, error_msg, rows_upserted)
       VALUES ($1, $2, NOW(), $3, $4, $5)`,
      [requireClientId(), syncType, status, errorMsg, rows]
    );
  } catch (e) {
    logger.warn('Failed to write sync_log:', e.message);
  }
}

/**
 * Get report rows for a date range.
 * Pipeline: Redis (fast) → PostgreSQL (present + daily) → live GAM.
 */
async function getReportRange(startDate, endDate, userId = null) {
  const cacheKey = tenantKey(`report:rows:${startDate}:${endDate}`);
  try {
    const cached = await redisGet(cacheKey);
    if (cached) return { rows: cached, cached: true };
  } catch (e) {
    logger.warn('redisGet failed in getReportRange:', e.message);
  }

  try {
    const covered = await hasCompleteDbCoverage(startDate, endDate);
    if (covered) {
      let normalizedRows;
      if (typeof fetchLeanRowsFromDB === 'function') {
        normalizedRows = await fetchLeanRowsFromDB(startDate, endDate);
      } else {
        const rows = await fetchFromDB(startDate, endDate);
        normalizedRows = normalizeReportRows(rows);
      }
      if (normalizedRows && normalizedRows.length && rowsHaveLeanMetrics(normalizedRows)) {
        // Never cache huge grain arrays in Redis (heap + command burn).
        if (normalizedRows.length <= MAX_REDIS_ARRAY_ITEMS) {
          try { await redisSet(cacheKey, normalizedRows, TTL.REPORT); } catch (e) { logger.warn('redisSet failed in getReportRange:', e.message); }
        }
        return { rows: normalizedRows, source: 'db' };
      }
    }
  } catch (e) {
    logger.warn('fetchFromDB failed in getReportRange:', e.message);
  }

  try {
    const rawGamRows = await fetchFromGAM(startDate, endDate);
    if (!Array.isArray(rawGamRows) || !rawGamRows.length) {
      return { rows: [] };
    }

    const normalizedRows = normalizeReportRows(rawGamRows.map((row) => {
      const dimensions = {};
      const metrics = {};
      for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('Dimension.')) {
          dimensions[k.replace('Dimension.', '')] = v;
        } else if (k.startsWith('Column.')) {
          metrics[k.replace('Column.', '')] = parseFloat(v) || 0;
        }
      }
      return { dimensions, metrics };
    }));

    try {
      const normalizedForUpsert = normalizeGAMRows(rawGamRows);
      await persistSyncedRows(normalizedForUpsert, 'range-fetch');
    } catch (e) {
      logger.warn('Failed to persist GAM rows to Postgres:', e.message);
    }

    if (normalizedRows.length <= MAX_REDIS_ARRAY_ITEMS) {
      try { await redisSet(cacheKey, normalizedRows, TTL.REPORT); } catch (e) { logger.warn('redisSet failed in getReportRange after GAM fetch:', e.message); }
    }
    return { rows: normalizedRows, source: 'gam' };
  } catch (e) {
    logger.error('GAM fallback failed in getReportRange:', e.message);
    return { rows: [] };
  }
}

/**
 * Stable hash for a Reporting-page query (dims/metrics/country/date range).
 * Inventory filters are applied after the dump so one GAM/adhoc rowset is reused.
 */
function buildAdhocQueryHash(filters = {}) {
  const part = (v) => {
    if (v == null || v === '') return '';
    if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean).sort().join('|');
    return String(v).trim();
  };
  const stable = [
    part(filters.startDate),
    part(filters.endDate),
    part(filters.country),
    part(filters.reportDimensions),
    part(filters.reportMetrics),
  ].join('\n');
  return crypto.createHash('md5').update(stable).digest('hex').slice(0, 24);
}

async function hasAdhocCoverage(startDate, endDate, queryHash) {
  if (!queryHash || !startDate || !endDate) return false;
  const { rows } = await query(
    `SELECT row_count
     FROM report_adhoc_coverage
     WHERE query_hash = $1 AND start_date = $2::date AND end_date = $3::date
     LIMIT 1`,
    [queryHash, startDate, endDate]
  );
  // Only treat as covered when real rows were stored. Empty markers must not
  // block a live GAM fetch for past Reporting queries.
  return rows.length > 0 && Number(rows[0].row_count) > 0;
}

const MONEY_METRIC_KEY = /revenue|ecpm|cpc|earnings|cost_per/i;

/**
 * Repair report_adhoc rows stored before GAM money columns were parsed as micros:
 * 5764 micros ($0.005764) was saved as 5764 dollars, which showed a $16.7k day as $2M.
 *
 * The old parser mangled exactly one band — whole micros from 1000 to 999999, i.e. real
 * amounts under $1 — and divided everything above it correctly. So a stored value that
 * is a whole number in that band is always un-divided micros: a genuine row would have
 * to be worth exactly $5,764.000000 to collide. Anything fractional is already dollars.
 * Safe to delete once these cached queries have been refreshed from GAM.
 */
const LEGACY_MICROS_MIN = 1000;
const LEGACY_MICROS_MAX = 1e6;

function repairLegacyMicrosMetrics(rawMetrics) {
  const metrics = { ...(rawMetrics || {}) };
  for (const [key, value] of Object.entries(metrics)) {
    if (!MONEY_METRIC_KEY.test(key)) continue;
    const num = Number(value);
    if (!Number.isFinite(num)) continue;
    const abs = Math.abs(num);
    if (num !== Math.floor(num)) continue;
    if (abs < LEGACY_MICROS_MIN || abs >= LEGACY_MICROS_MAX) continue;
    metrics[key] = +(num / 1e6).toFixed(6);
  }
  return metrics;
}

/**
 * Read Reporting-page rows from report_adhoc for an exact query_hash + date range.
 * Returns canonical flat rows (via normalizeReportRows).
 */
async function fetchAdhocFromDB(startDate, endDate, queryHash) {
  if (!queryHash) return [];
  const { rows } = await query(
    `SELECT
       to_char(report_date, 'YYYY-MM-DD') AS report_date,
       dimensions,
       metrics,
       currency,
       inv_domain,
       inv_site,
       inv_ad_unit,
       inv_app
     FROM report_adhoc
     WHERE query_hash = $1
       AND report_date BETWEEN $2::date AND $3::date
     ORDER BY report_date DESC`,
    [queryHash, startDate, endDate]
  );

  return normalizeReportRows(rows.map((row) => {
    const dimensions = { ...(row.dimensions || {}) };
    const metrics = repairLegacyMicrosMetrics(row.metrics);
    if (row.inv_domain && !dimensions.domainName) {
      dimensions.domainName = row.inv_domain;
      dimensions.domain = row.inv_domain;
    }
    if (row.inv_site && !dimensions.siteUrl) {
      dimensions.siteUrl = row.inv_site;
      dimensions.gamSite = dimensions.gamSite || row.inv_site;
    }
    if (row.inv_ad_unit && !dimensions.AD_UNIT_NAME && !dimensions.site) {
      dimensions.AD_UNIT_NAME = row.inv_ad_unit;
      dimensions.ad_unit_name = row.inv_ad_unit;
      dimensions.site = row.inv_ad_unit;
    }
    if (row.inv_app && !dimensions.appId) {
      dimensions.appId = row.inv_app;
      dimensions.appPackage = dimensions.appPackage || row.inv_app;
    }
    return {
      ...dimensions,
      ...metrics,
      report_date: row.report_date,
      date: row.report_date || dimensions.date || dimensions.DATE,
      dimensions,
      metrics,
      currency: row.currency || 'USD',
    };
  }));
}

/**
 * Persist Reporting-page GAM rows into report_adhoc (never report_daily/present).
 * Also writes a coverage marker for the exact date range + query_hash.
 */
async function persistAdhocRows(rows, opts = {}) {
  const {
    queryHash,
    startDate,
    endDate,
    dimKeys = [],
    metricKeys = [],
    syncType = 'report-adhoc',
  } = opts;
  if (!queryHash) {
    logger.warn(`[${syncType}] persistAdhocRows skipped — missing queryHash`);
    return 0;
  }

  const list = Array.isArray(rows) ? rows : [];
  let upserted = 0;

  for (const row of list) {
    const reportDate = toYmd(row.report_date || row.date) || toYmd(startDate);
    if (!reportDate) continue;

    const srcDims = { ...(row.dimensions || {}) };
    const srcMetrics = { ...(row.metrics || {}) };
    for (const [k, v] of Object.entries(row)) {
      if (k === 'dimensions' || k === 'metrics') continue;
      if (v == null || v === '') continue;
      if (typeof v === 'number' || typeof v === 'boolean') {
        if (srcMetrics[k] == null) srcMetrics[k] = v;
      } else if (typeof v === 'string' || typeof v === 'object') {
        if (srcDims[k] == null && !['currency', 'report_date', 'date'].includes(k)) {
          // Prefer known metric names into metrics bag.
          const metricLike = /revenue|impression|click|ecpm|ctr|viewable|rate|unfilled|fill/i.test(k);
          if (metricLike && typeof v !== 'object') srcMetrics[k] = v;
          else if (typeof v !== 'object') srcDims[k] = v;
        }
      }
    }

    const { dimensions, inv } = attachInventoryDimensions(srcDims);
    const hash = dimHash(dimensions);
    try {
      await query(
        `INSERT INTO report_adhoc
           (client_id, report_date, query_hash, dim_hash, dimensions, metrics,
            dim_keys, metric_keys, currency, synced_at,
            inv_domain, inv_site, inv_ad_unit, inv_app)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), $10, $11, $12, $13)
         ON CONFLICT (client_id, report_date, query_hash, dim_hash)
         DO UPDATE SET
           dimensions  = EXCLUDED.dimensions,
           metrics     = EXCLUDED.metrics,
           dim_keys    = EXCLUDED.dim_keys,
           metric_keys = EXCLUDED.metric_keys,
           currency    = EXCLUDED.currency,
           synced_at   = EXCLUDED.synced_at,
           inv_domain  = EXCLUDED.inv_domain,
           inv_site    = EXCLUDED.inv_site,
           inv_ad_unit = EXCLUDED.inv_ad_unit,
           inv_app     = EXCLUDED.inv_app`,
        [
          requireClientId(),
          reportDate,
          queryHash,
          hash,
          dimensions,
          srcMetrics,
          dimKeys,
          metricKeys,
          row.currency || 'USD',
          inv.domainName || null,
          inv.siteUrl || null,
          inv.adUnit || null,
          inv.appId || null,
        ]
      );
      upserted += 1;
    } catch (e) {
      logger.error(`[${syncType}] ❌ Upsert FAILED into report_adhoc date=${reportDate}:`, e.message);
      throw e;
    }
  }

  const covStart = toYmd(startDate) || (list[0] && toYmd(list[0].report_date || list[0].date));
  const covEnd = toYmd(endDate) || covStart;
  if (covStart && covEnd) {
    await query(
      `INSERT INTO report_adhoc_coverage (client_id, query_hash, start_date, end_date, row_count, synced_at)
       VALUES ($1, $2, $3::date, $4::date, $5, NOW())
       ON CONFLICT (client_id, query_hash, start_date, end_date)
       DO UPDATE SET row_count = EXCLUDED.row_count, synced_at = EXCLUDED.synced_at`,
      [requireClientId(), queryHash, covStart, covEnd, upserted]
    );
  }

  logger.info(`[${syncType}] Upserted ${upserted} rows into report_adhoc (query=${queryHash.slice(0, 8)}…)`);
  return upserted;
}

function buildFullSyncReportXML(dimensions, metrics, buildDateXML, startDate, endDate) {
  const dimXML = dimensions.map((d) => `<dimensions>${d}</dimensions>`).join('\n    ');
  const colXML = metrics.map((m) => `<columns>${m}</columns>`).join('\n    ');
  return `
    ${dimXML}
    ${colXML}
    ${buildDateXML(startDate, endDate)}
    <dateRangeType>CUSTOM_DATE</dateRangeType>`;
}

/**
 * Fetch Reporting-builder fields from GAM using compatible dim slices × metric batches.
 * Streams each slice via onSlice when provided so Node never holds all slices in heap.
 */
async function fetchFullFromGAM(startDate, endDate, { onSlice } = {}) {
  const { getToken, runReportAndDownload, buildDateXML } = require('../gam/reportTransport');
  const token = await getToken();
  const currency = process.env.GAM_CURRENCY || 'USD';
  const out = [];
  let okSlices = 0;
  let failSlices = 0;
  let totalRows = 0;

  async function tryPull(dims, metrics, label) {
    const attempts = [
      metrics,
      metrics.slice(0, Math.min(4, metrics.length)),
      SAFE_METRICS.slice(0, 4),
    ];
    // Dedupe identical attempts
    const seen = new Set();
    for (const cols of attempts) {
      const key = cols.join(',');
      if (!cols.length || seen.has(key)) continue;
      seen.add(key);
      try {
        const xml = buildFullSyncReportXML(dims, cols, buildDateXML, startDate, endDate);
        const raw = await runReportAndDownload(xml, token);
        if (Array.isArray(raw) && raw.length) {
          return { raw, metrics: cols };
        }
        logger.warn(`[full-sync] ${label} returned 0 rows (metrics=${cols.length})`);
      } catch (err) {
        logger.warn(`[full-sync] ${label} failed (${cols.length} metrics): ${String(err.message || err).slice(0, 140)}`);
      }
    }
    // Last resort: drop trailing dims one-by-one down to DATE + 2 dims
    let thin = [...dims];
    while (thin.length > 3) {
      thin = thin.slice(0, -1);
      try {
        const cols = SAFE_METRICS.slice(0, 4);
        const xml = buildFullSyncReportXML(thin, cols, buildDateXML, startDate, endDate);
        const raw = await runReportAndDownload(xml, token);
        if (Array.isArray(raw) && raw.length) {
          logger.info(`[full-sync] ${label} OK via thin dims=[${thin.join(',')}]`);
          return { raw, metrics: cols, dims: thin };
        }
      } catch (err) {
        logger.warn(`[full-sync] ${label} thin dims failed: ${String(err.message || err).slice(0, 100)}`);
      }
    }
    return null;
  }

  for (const slice of FULL_SYNC_DIM_SLICES) {
    for (const batch of FULL_SYNC_METRIC_BATCHES) {
      const sliceKey = `${slice.key}__${batch.key}`;
      const got = await tryPull(slice.dims, batch.metrics, sliceKey);
      if (!got?.raw?.length) {
        failSlices += 1;
        continue;
      }
      const usedDims = got.dims || slice.dims;
      const normalized = normalizeGAMRows(got.raw, currency).map((row) => ({
        ...row,
        slice_key: sliceKey,
        dim_keys: usedDims,
        metric_keys: got.metrics,
      }));
      // Drop raw ASAP — keep only normalized for upsert.
      got.raw.length = 0;
      totalRows += normalized.length;
      okSlices += 1;
      logger.info(
        `[full-sync] ${sliceKey} OK rows=${normalized.length} dims=${usedDims.length} metrics=${got.metrics.length}`
      );
      if (typeof onSlice === 'function') {
        await onSlice(normalized);
      } else {
        for (let i = 0; i < normalized.length; i += 1) out.push(normalized[i]);
      }
    }
  }

  logger.info(
    `[full-sync] range ${startDate}..${endDate} → ${totalRows} rows`
    + ` (${okSlices} slices ok, ${failSlices} failed/empty)`
    + (typeof onSlice === 'function' ? ' [streamed]' : '')
  );
  return typeof onSlice === 'function' ? [] : out;
}

async function insertFullRowsInto(table, rows, syncType) {
  if (table !== 'report_full_daily' && table !== 'report_full_present') {
    throw new Error(`Unsupported full report table: ${table}`);
  }
  if (!rows.length) return 0;

  const order = [];
  const byKey = new Map();
  for (const row of rows) {
    const { dimensions, inv } = attachInventoryDimensions(row.dimensions || {});
    const hash = dimHash(dimensions);
    const sliceKey = String(row.slice_key || 'default');
    const key = `${row.report_date}\0${sliceKey}\0${hash}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        report_date: row.report_date,
        slice_key: sliceKey,
        dimensions,
        metrics: { ...(row.metrics || {}) },
        dim_keys: row.dim_keys || [],
        metric_keys: row.metric_keys || [],
        currency: row.currency || 'USD',
        inv,
      });
      order.push(key);
    } else {
      existing.metrics = mergeMetricObjects(existing.metrics, row.metrics);
    }
  }
  const deduped = order.map((k) => byKey.get(k));
  if (deduped.length < rows.length) {
    logger.info(`[${syncType}] Deduped ${rows.length} → ${deduped.length} rows before upsert into ${table}`);
  }

  const BATCH = Math.max(50, parseInt(process.env.PG_UPSERT_BATCH || '200', 10));
  let upserted = 0;

  for (let i = 0; i < deduped.length; i += BATCH) {
    const chunk = deduped.slice(i, i + BATCH);
    const values = [];
    const params = [];
    let p = 1;
    for (const row of chunk) {
      const inv = row.inv || {};
      const hash = dimHash(row.dimensions || {});
      values.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}::jsonb, $${p++}::jsonb, $${p++}::text[], $${p++}::text[], $${p++}, NOW(), $${p++}, $${p++}, $${p++}, $${p++})`
      );
      params.push(
        requireClientId(),
        row.report_date,
        row.slice_key || 'default',
        hash,
        JSON.stringify(row.dimensions || {}),
        JSON.stringify(row.metrics || {}),
        row.dim_keys || [],
        row.metric_keys || [],
        row.currency || 'USD',
        inv.domainName || null,
        inv.siteUrl || null,
        inv.adUnit || null,
        inv.appId || null,
      );
    }
    try {
      await query(
        `INSERT INTO ${table}
           (client_id, report_date, slice_key, dim_hash, dimensions, metrics,
            dim_keys, metric_keys, currency, synced_at,
            inv_domain, inv_site, inv_ad_unit, inv_app)
         VALUES ${values.join(',\n')}
         ON CONFLICT (client_id, report_date, slice_key, dim_hash)
         DO UPDATE SET
           dimensions  = EXCLUDED.dimensions,
           metrics     = EXCLUDED.metrics,
           dim_keys    = EXCLUDED.dim_keys,
           metric_keys = EXCLUDED.metric_keys,
           currency    = EXCLUDED.currency,
           synced_at   = EXCLUDED.synced_at,
           inv_domain  = EXCLUDED.inv_domain,
           inv_site    = EXCLUDED.inv_site,
           inv_ad_unit = EXCLUDED.inv_ad_unit,
           inv_app     = EXCLUDED.inv_app`,
        params
      );
      upserted += chunk.length;
    } catch (e) {
      logger.error(`[${syncType}] ❌ Batch upsert FAILED into ${table} (batch@${i}):`, e.message);
      throw e;
    }
  }
  return upserted;
}

async function replaceFullPresentRows(rows, syncType = 'sync-full-today') {
  // Any leftover past days in present must move to daily before we wipe present.
  try {
    await migrateStaleFullPresentToDaily(syncType);
  } catch (e) {
    logger.warn(`[${syncType}] stale full-present migrate skipped:`, e.message);
  }

  const today = todayInTZ();
  // Present table is today-only — drop any accidental non-today rows from the payload.
  const todayRows = (rows || []).filter((r) => toYmd(r.report_date) === today);

  await query('DELETE FROM report_full_present WHERE client_id = $1::uuid', [requireClientId()]);
  logger.info(`[${syncType}] Cleared previous report_full_present data`);
  if (!todayRows.length) return 0;
  const upserted = await insertFullRowsInto('report_full_present', todayRows, syncType);
  logger.info(`[${syncType}] Stored ${upserted} rows in report_full_present (today=${today})`);
  return upserted;
}

/**
 * Move any non-today rows out of report_full_present → report_full_daily.
 * Keeps present = current day only (same contract as report_present).
 */
async function migrateStaleFullPresentToDaily(syncType = 'migrate-full-present') {
  const today = todayInTZ();
  const { rows } = await query(
    `SELECT report_date, slice_key, dimensions, metrics, dim_keys, metric_keys, currency
     FROM report_full_present
     WHERE report_date < $1::date`,
    [today]
  );
  if (!rows.length) return 0;

  const mapped = rows.map((row) => ({
    report_date: toYmd(row.report_date),
    slice_key: row.slice_key,
    dimensions: row.dimensions || {},
    metrics: row.metrics || {},
    dim_keys: row.dim_keys || [],
    metric_keys: row.metric_keys || [],
    currency: row.currency || 'USD',
  })).filter((r) => r.report_date);

  const upserted = await replaceFullHistoricalRows(mapped, `${syncType}-stale`);
  await query(
    `DELETE FROM report_full_present WHERE client_id = $2::uuid AND report_date < $1::date`,
    [today, requireClientId()]
  );
  logger.info(
    `[${syncType}] Migrated ${upserted} stale full-present row(s) → report_full_daily (before ${today})`
  );
  return upserted;
}

async function replaceFullHistoricalRows(rows, syncType = 'sync-full-day') {
  const dates = [...new Set((rows || []).map((r) => toYmd(r.report_date)).filter(Boolean))];
  if (dates.length) {
    await query(
      `DELETE FROM report_full_daily WHERE client_id = $2::uuid AND report_date = ANY($1::date[])`,
      [dates, requireClientId()]
    );
    logger.info(`[${syncType}] Cleared report_full_daily for ${dates.length} date(s)`);
  }
  if (!rows?.length) return 0;
  const upserted = await insertFullRowsInto('report_full_daily', rows, syncType);
  logger.info(`[${syncType}] Upserted ${upserted} rows into report_full_daily`);
  return upserted;
}

async function promoteFullPresentToDaily(syncType = 'promote-full-present') {
  const { rows } = await query(
    `SELECT report_date, slice_key, dimensions, metrics, dim_keys, metric_keys, currency
     FROM report_full_present`
  );
  if (!rows.length) {
    logger.info(`[${syncType}] No full-present rows to promote`);
    return 0;
  }
  const mapped = rows.map((row) => ({
    report_date: toYmd(row.report_date),
    slice_key: row.slice_key,
    dimensions: row.dimensions || {},
    metrics: row.metrics || {},
    dim_keys: row.dim_keys || [],
    metric_keys: row.metric_keys || [],
    currency: row.currency || 'USD',
  })).filter((r) => r.report_date);
  const upserted = await replaceFullHistoricalRows(mapped, syncType);
  // After end-of-day promote, present still holds today until next day's sync clears it.
  // If promoting a completed calendar day that is no longer "today", clear those dates.
  const today = todayInTZ();
  await query(
    `DELETE FROM report_full_present WHERE client_id = $2::uuid AND report_date < $1::date`,
    [today, requireClientId()]
  );
  logger.info(`[${syncType}] Promoted ${upserted} rows → report_full_daily`);
  return upserted;
}

/**
 * Lean + full sync for one day. Lean keeps dashboard fast; full covers Reporting fields.
 */
async function syncFullDateRangeFromGAM(startDate, endDate, syncType = 'sync-full-backfill') {
  if (process.env.FULL_SYNC_DISABLED === 'true') {
    logger.info(`[${syncType}] FULL_SYNC_DISABLED=true — skipping full tables`);
    return 0;
  }
  const today = todayInTZ();
  const days = [];
  let cursor = startDate;
  while (cursor <= endDate) {
    days.push(cursor);
    cursor = shiftDate(cursor, 1);
  }

  let total = 0;
  for (const day of days) {
    try {
      // Stream slice → upsert → discard (never hold 7×3 CSVs in heap at once).
      if (day === today) {
        try {
          await migrateStaleFullPresentToDaily(`${syncType}:${day}`);
        } catch (e) {
          logger.warn(`[${syncType}] stale full-present migrate skipped:`, e.message);
        }
        await query('DELETE FROM report_full_present WHERE client_id = $1::uuid', [requireClientId()]);
        await fetchFullFromGAM(day, day, {
          onSlice: async (sliceRows) => {
            const todayRows = (sliceRows || []).filter((r) => toYmd(r.report_date) === today);
            if (!todayRows.length) return;
            total += await insertFullRowsInto('report_full_present', todayRows, `${syncType}:${day}`);
          },
        });
        logger.info(`[${syncType}] full day ${day} → report_full_present (streamed, total≈${total})`);
      } else {
        await query(
          `DELETE FROM report_full_daily WHERE client_id = $2::uuid AND report_date = $1::date`,
          [day, requireClientId()]
        );
        await fetchFullFromGAM(day, day, {
          onSlice: async (sliceRows) => {
            if (!sliceRows?.length) return;
            total += await insertFullRowsInto('report_full_daily', sliceRows, `${syncType}:${day}`);
          },
        });
        logger.info(`[${syncType}] full day ${day} → report_full_daily (streamed, total≈${total})`);
      }
    } catch (e) {
      logger.error(`[${syncType}] full day ${day} failed:`, e.message);
      // Don't fail the whole lean sync — full is best-effort enrichment.
      if (process.env.FULL_SYNC_STRICT === 'true') throw e;
    }
  }
  return total;
}

/**
 * Map a report_full_* SQL row into the canonical Reporting row shape.
 * Stored metrics use GAM Column enums (revenue often in micros).
 */
function mapFullDbRowToReportRow(row) {
  const dimensions = { ...(row.dimensions || {}) };
  const rawMetrics = { ...(row.metrics || {}) };
  if (row.inv_domain && !dimensions.domainName) {
    dimensions.domainName = row.inv_domain;
    dimensions.domain = row.inv_domain;
    dimensions.DOMAIN = dimensions.DOMAIN || row.inv_domain;
  }
  if (row.inv_site && !dimensions.siteUrl) {
    dimensions.siteUrl = row.inv_site;
    dimensions.gamSite = dimensions.gamSite || row.inv_site;
  }
  if (row.inv_ad_unit && !dimensions.AD_UNIT_NAME && !dimensions.site) {
    dimensions.AD_UNIT_NAME = row.inv_ad_unit;
    dimensions.ad_unit_name = row.inv_ad_unit;
    dimensions.site = row.inv_ad_unit;
  }
  if (row.inv_app && !dimensions.appId) {
    dimensions.appId = row.inv_app;
    dimensions.appPackage = dimensions.appPackage || row.inv_app;
  }

  const metrics = {};
  for (const [api, raw] of Object.entries(rawMetrics)) {
    const catalogId = String(api).toLowerCase();
    metrics[catalogId] = parseGamMetricValue(api, raw);
    // Keep uppercase keys too for callers that look at GAM enums.
    metrics[api] = metrics[catalogId];
  }

  const impression = Math.round(
    Number(metrics.total_line_item_level_impressions
      ?? metrics.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS
      ?? 0) || 0
  );
  const clicks = Math.round(
    Number(metrics.total_line_item_level_clicks
      ?? metrics.TOTAL_LINE_ITEM_LEVEL_CLICKS
      ?? 0) || 0
  );
  const ctr = impression > 0 && clicks > 0
    ? +((clicks / impression) * 100).toFixed(4)
    : Number(metrics.total_line_item_level_ctr ?? metrics.TOTAL_LINE_ITEM_LEVEL_CTR) || 0;
  const revenue = pickRowRevenueDollars({
    metrics,
    TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE: metrics.TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE,
    TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE: metrics.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE,
    total_line_item_level_all_revenue: metrics.total_line_item_level_all_revenue,
    total_line_item_level_cpm_and_cpc_revenue: metrics.total_line_item_level_cpm_and_cpc_revenue,
  });

  let viewableRate = Number(
    metrics.total_active_view_viewable_impressions_rate
      ?? metrics.TOTAL_ACTIVE_VIEW_VIEWABLE_IMPRESSIONS_RATE
      ?? 0
  ) || 0;
  if (viewableRate > 0 && viewableRate <= 1) viewableRate = +(viewableRate * 100).toFixed(2);

  const date = row.report_date || dimensions.DATE || dimensions.date || '';
  return normalizeReportRows([{
    report_date: date,
    date,
    dimensions,
    metrics,
    currency: row.currency || 'USD',
    impression,
    revenue,
    clicks,
    ctr,
    viewableRate,
    site: dimensions.site || dimensions.AD_UNIT_NAME || dimensions.ad_unit_name || '—',
    domainName: dimensions.domainName || dimensions.DOMAIN || dimensions.domain || '',
    siteUrl: dimensions.siteUrl || dimensions.gamSite || '',
    gamSite: dimensions.gamSite || dimensions.siteUrl || '',
    appId: dimensions.appId || dimensions.appPackage || '',
    appPackage: dimensions.appPackage || dimensions.appId || '',
    country: dimensions.COUNTRY_NAME || dimensions.country_name || dimensions.country || '',
    device: dimensions.DEVICE_CATEGORY_NAME || dimensions.device_category_name || dimensions.device || '',
  }])[0];
}

/**
 * Fast Reporting bundle from report_full_present / report_full_daily.
 * Picks a covering slice, aggregates summary/trend in SQL, caps table rows.
 * Returns null when the warehouse has no rows for the chosen slice + range.
 */
async function fetchFullReportBundleFromDB(startDate, endDate, opts = {}) {
  const tableLimit = Math.min(Math.max(parseInt(opts.tableLimit, 10) || 2500, 50), 5000);
  const dimApis = (opts.dimensionApis || []).map((d) => String(d).toUpperCase()).filter(Boolean);
  const metricApis = (opts.metricApis || []).map((m) => String(m).toUpperCase()).filter(Boolean);
  const pick = pickBestFullSlice(dimApis, metricApis);
  if (!pick) return null;

  const today = todayInTZ();
  const buildBranch = (table, from, to) => {
    const params = [pick.sliceKey, from, to];
    let extra = ` AND slice_key = $1 AND report_date BETWEEN $2::date AND $3::date`;
    extra = appendLeanInventoryFilters(params, extra, opts);
    return { table, sql: `FROM ${table} WHERE TRUE${extra}`, params };
  };

  const branches = [];
  if (startDate <= today && endDate >= today) {
    branches.push(buildBranch('report_full_present', startDate, endDate));
  }
  if (startDate < today) {
    const pastEnd = endDate < today ? endDate : shiftDate(today, -1);
    if (startDate <= pastEnd) {
      branches.push(buildBranch('report_full_daily', startDate, pastEnd));
    }
  }
  if (!branches.length) return null;

  const { revenueExpr } = leanRevenueSqlFragments();
  const revExpr = revenueExpr;
  const impExpr = `COALESCE((metrics->>'TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS')::float8, 0)`;

  const runAgg = async (selectSql, orderLimit = '') => {
    const merged = [];
    for (const b of branches) {
      const { rows } = await query(
        `${selectSql} ${b.sql} ${orderLimit}`.replace(/\s+/g, ' ').trim(),
        b.params
      );
      merged.push(...rows);
    }
    return merged;
  };

  const totalsRows = await runAgg(`
    SELECT
      COALESCE(SUM(${impExpr}), 0)::float8 AS impressions,
      COALESCE(SUM(${revExpr}), 0)::float8 AS revenue_raw,
      COUNT(*)::int AS row_count
  `);
  let impressions = 0;
  let revenueRaw = 0;
  let grainCount = 0;
  for (const t of totalsRows) {
    impressions += Number(t.impressions) || 0;
    revenueRaw += Number(t.revenue_raw) || 0;
    grainCount += Number(t.row_count) || 0;
  }
  if (!grainCount) return null;

  // Stored revenue is typically dollars after sync; only treat clear micros.
  let revenue = coerceWarehouseRevenue(revenueRaw, impressions);
  impressions = Math.round(impressions);

  const trendRaw = await runAgg(`
    SELECT
      to_char(report_date, 'YYYY-MM-DD') AS date,
      COALESCE(SUM(${revExpr}), 0)::float8 AS earning_raw,
      COALESCE(SUM(${impExpr}), 0)::float8 AS impressions
    `, 'GROUP BY report_date');
  const trendMap = new Map();
  for (const r of trendRaw) {
    const imps = Math.round(Number(r.impressions) || 0);
    const earning = coerceWarehouseRevenue(r.earning_raw, imps);
    const prev = trendMap.get(r.date) || { date: r.date, earning: 0, impressions: 0 };
    prev.earning = +(prev.earning + earning).toFixed(2);
    prev.impressions += imps;
    trendMap.set(r.date, prev);
  }
  const trend = [...trendMap.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  // Cap table source — prefer rows with real metrics (date DESC alone surfaces many $0 rows).
  const tableRowsRaw = [];
  for (const b of branches) {
    if (tableRowsRaw.length >= tableLimit) break;
    const remaining = tableLimit - tableRowsRaw.length;
    const { rows } = await query(
      `SELECT
         to_char(report_date, 'YYYY-MM-DD') AS report_date,
         dimensions, metrics, currency,
         inv_domain, inv_site, inv_ad_unit, inv_app
       ${b.sql}
         AND ${impExpr} > 0
       ORDER BY report_date DESC, ${revExpr} DESC NULLS LAST, ${impExpr} DESC NULLS LAST
       LIMIT ${remaining}`.replace(/\s+/g, ' ').trim(),
      b.params
    );
    tableRowsRaw.push(...rows);
  }
  // If every row was zero-metric, still return a capped sample so UI isn't blank.
  if (!tableRowsRaw.length) {
    for (const b of branches) {
      if (tableRowsRaw.length >= tableLimit) break;
      const remaining = tableLimit - tableRowsRaw.length;
      const { rows } = await query(
        `SELECT
           to_char(report_date, 'YYYY-MM-DD') AS report_date,
           dimensions, metrics, currency,
           inv_domain, inv_site, inv_ad_unit, inv_app
         ${b.sql}
         ORDER BY report_date DESC
         LIMIT ${remaining}`.replace(/\s+/g, ' ').trim(),
        b.params
      );
      tableRowsRaw.push(...rows);
    }
  }
  const rows = tableRowsRaw.map(mapFullDbRowToReportRow).map((r) => {
    // Keep metrics bag in dollars (same as legacy revenue/impression) for the Reporting table.
    const metrics = { ...(r.metrics || {}) };
    if (r.revenue != null) {
      metrics.total_line_item_level_cpm_and_cpc_revenue = Number(r.revenue) || 0;
      metrics.TOTAL_LINE_ITEM_LEVEL_CPM_AND_CPC_REVENUE = metrics.total_line_item_level_cpm_and_cpc_revenue;
    }
    if (r.impression != null) {
      metrics.total_line_item_level_impressions = Number(r.impression) || 0;
      metrics.TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS = metrics.total_line_item_level_impressions;
    }
    return { ...r, metrics };
  });

  const skipped = [
    ...(pick.missingDims || []),
    ...(pick.missingMetrics || []),
  ];
  const GAM_DIM_LABEL = {
    DATE: 'Date', COUNTRY_NAME: 'Country', DEVICE_CATEGORY_NAME: 'Device',
    AD_UNIT_NAME: 'Ad unit', SITE_NAME: 'Site', DOMAIN: 'Domain',
    MOBILE_APP_NAME: 'App names', MOBILE_APP_RESOLVED_ID: 'App ID',
    PROGRAMMATIC_CHANNEL_NAME: 'Programmatic channel', DEMAND_CHANNEL_NAME: 'Demand channel',
    REGION_NAME: 'Region', CITY_NAME: 'City', HOUR: 'Hour',
    BROWSER_NAME: 'Browser', OPERATING_SYSTEM_NAME: 'Operating system',
    COUNTRY_CODE: 'Country code',
  };
  const labelOf = (api) => GAM_DIM_LABEL[api]
    || String(api).replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  return {
    rows,
    trend,
    summary: {
      totalRevenue: revenue,
      totalDomains: countAppAndWebsiteDomainsFromRows(rows),
      offeredRecords: grainCount,
      impressions,
      revenue,
      currency: opts.currency || 'USD',
    },
    pagination: {
      totalRows: grainCount,
      truncated: grainCount > rows.length,
      allRows: false,
      compact: true,
    },
    grainCount,
    source: 'report_full',
    sliceKey: pick.sliceKey,
    reportWarning: skipped.length ? 'partial' : null,
    reportWarningSkipped: skipped.map(labelOf),
    reportWarningUsed: (pick.usedDims || []).map(labelOf),
    reportWarningUsedIds: (opts.dimensionIds || []).filter((id) => {
      const api = String(id).toUpperCase();
      return (pick.usedDims || []).includes(api) || api === 'DATE';
    }),
    reportWarningUsedMetricIds: (opts.metricIds || []).filter((id) => {
      const api = String(id).toUpperCase();
      return (pick.usedMetrics || []).includes(api);
    }),
  };
}

module.exports = {
  fetchDomainUserRowsFromRollup,
  rollupMissingDays,
  upsertRows,
  replacePresentRows,
  replaceHistoricalRows,
  promotePresentToDaily,
  migrateStalePresentToDaily,
  persistSyncedRows,
  fetchFromDB,
  fetchLeanRowsFromDB,
  fetchLeanOverviewTotalsFromDB,
  fetchLeanDashboardBundleFromDB,
  fetchReportingBundleFromDB,
  fetchFullReportBundleFromDB,
  countAppAndWebsiteDomainsFromRows,
  pickBestFullSlice,
  rebuildRollupsForDates,
  backfillAllRollups,
  enrichUnfilledFromAppSlice,
  fetchUnitDailyRollupBundle,
  rowsHaveLeanMetrics,
  fetchFromGAM,
  streamSyncFromGAM,
  syncDateRangeFromGAM,
  syncCompleteDateRangeFromGAM,
  dailyHasCountryAndDevice,
  presentHasCountryAndDevice,
  listDatesMissingRichDims,
  listMissingGrainDates,
  fillMissingGrainDates,
  hasCompleteDbCoverage,
  getRangeCoverage,
  normalizeGAMRows,
  invalidateCacheForDate,
  logSync,
  dimHash,
  getReportRange,
  LEAN_SYNC_DIM_SLICES,
  buildSyncReportXML,
  buildAdhocQueryHash,
  hasAdhocCoverage,
  fetchAdhocFromDB,
  persistAdhocRows,
  fetchFullFromGAM,
  replaceFullPresentRows,
  replaceFullHistoricalRows,
  promoteFullPresentToDaily,
  migrateStaleFullPresentToDaily,
  syncFullDateRangeFromGAM,
  archiveColdDaysForClient: archiveService.archiveColdDaysForClient,
};
