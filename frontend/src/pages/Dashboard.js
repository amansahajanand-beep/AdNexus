import React, { useState, useEffect, useCallback, useRef, useMemo, startTransition } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, BarChart, Bar,
  LineChart, Line, ComposedChart,
} from 'recharts';
import { reportsAPI, roiAPI } from '../utils/api';
import DashboardFinanceKpis from '../components/dashboard/DashboardFinanceKpis';
import RevenueVsSpendChart from '../components/dashboard/RevenueVsSpendChart';
import TopDomainsByRevenue from '../components/dashboard/TopDomainsByRevenue';
import DashboardPerformanceKpis from '../components/dashboard/DashboardPerformanceKpis';
import TopAppsByProfit from '../components/dashboard/TopAppsByProfit';
import { useAuth } from '../store/useAuth';
import TimezoneSwitcher from '../components/ui/TimezoneSwitcher';
import {
  mergeDashboardResponses,
  mergeOverviewResponses,
} from '../utils/report/mergeNetworkReports';
import { APP_TIMEZONE, nowTimeInTZ, todayInTZ } from '../utils/datetime';
import useReportTimezone from '../hooks/useReportTimezone';
import {
  getDateRestriction,
  clampDateRange,
  clampPresetRange,
  clampDateValue,
  initialReportDatesForUser,
  defaultReportRangeForUser,
  formatDateRestrictionLabel,
  allowedDatePresets,
  isPresetAllowedForRestriction,
  isFixedDateRestriction,
  isCustomRangeIncomplete,
  committedReportDates,
} from '../utils/dateRestriction';
import AccessRestricted from '../components/ui/AccessRestricted';
import MultiSelect from '../components/ui/MultiSelect';
import FilterChips from '../components/ui/FilterChips';
import FilterHint from '../components/ui/FilterHint';
import InsightsStrip from '../components/ui/InsightsStrip';
import PageHeader from '../components/ui/PageHeader';
import { EmptyIcon, FilterFieldIcon } from '../components/ui/Icon';
import ChartHeader from '../components/ui/ChartHeader';
import ChartExportButton from '../components/ui/ChartExportButton';
import DataFreshness from '../components/ui/DataFreshness';
import ThresholdAlertBanner from '../components/ui/ThresholdAlertBanner';
import { useReportHotkeys } from '../hooks/useReportHotkeys';
import { showToast } from '../hooks/useToast';
import {
  previousPeriodRange,
  isPeriodAllowed,
  withPeriodDeltas,
  overlayPriorDaily,
  buildInsights,
  resolveCompareRange,
  compareLabelFor,
} from '../utils/periodCompare';
import { evaluateRevenueDropThreshold, evaluateRoiThresholds, evaluateEcpmDropThreshold } from '../utils/thresholdAlerts';
import { getLastPageFilters, saveLastPageFilters, clearLastPageFilters, LAST_FILTER_PAGES } from '../utils/lastPageFilters';
import {
  loadComparePrefs,
  saveComparePrefs,
} from '../utils/dashCharts';
import CompareRangeBar from '../components/ui/CompareRangeBar';
import { encodeReportShare, parseReportShare, copyReportLink } from '../utils/reportShare';
import { DATE_PRESETS } from '../utils/gamReportCatalog';
import { buildFilterDropdownOptions } from '../utils/catalogOptions';
import { buildAppliedFilterChips, removeFilterChip } from '../utils/filterChips';
import { normalizeInventorySelections, slimFiltersForPersist, isAllSelection, ALL_SENTINEL } from '../utils/inventorySelection';
import { saveReportPage } from '../store/slices/reportSlice';
import { isReportCacheFresh, slimDetailForCache } from '../hooks/useReportPageCache';
import { useMedia } from '../hooks/useMedia';
import {
  formatAxisMoney,
  formatAxisNumber,
  yAxisWidthForValues,
  dateAxisProps,
  chartMargins,
  truncateAxisLabel,
  categoryAxisWidth,
  categoryLabelMaxChars,
  scrollableChartMinWidth,
} from '../utils/chartAxis';
import ScrollableChart from '../components/ui/ScrollableChart';
import {
  resolveDashboardTableConfig,
  buildReportColumns,
  aggregateRowsByColumns,
  summarizeRowsForOverview,
} from '../utils/dynamicReportTable';
import { enrichReportRows } from '../utils/enrichReportRows';
import { usePermissions } from '../hooks/usePermissions';
import { NO_VIEW_REPORTS_MSG, NO_VIEW_REPORTS_TITLE, getAssignedInventoryScope, hasAssignedInventory, isAdmin } from '../utils/permissions';
import {
  EMPTY_INVENTORY_FILTERS,
  draftHasInventorySelection,
  getAssignedFilterVisibility,
  hasInventoryFilterSelection,
  hasConcreteInventoryFilterSelection,
  initialInventoryDraft,
  shouldAutoLoadScopedInventory,
  buildScopedDashboardApplied,
} from '../utils/assignedInventoryFilters';
import { getUserFacingMessage, logErrorForDebug } from '../utils/userFacingError';
import NoDomainsAssignedNote from '../components/ui/NoDomainsAssignedNote';
import {
  getRecentFilters,
  saveRecentFilter,
  applyRecentFilter,
  removeRecentFilter,
  clearRecentFilters,
  RECENT_FILTERS_CLEARED_EVENT,
} from '../utils/recentFilters';
import SavedFiltersBar from '../components/ui/SavedFiltersBar';
import SavePresetButton from '../components/ui/SavePresetButton';
import { SAVED_FILTERS_PAGES, getSavedFilters } from '../utils/savedFilters';
import { PRESET_PAGES, filtersOnlySnapshot } from '../utils/reportPresets';
import {
  CHART_COLORS,
  CHART_SERIES,
  CHART_GRID,
  CHART_AXIS_TICK,
  CHART_TOOLTIP_STYLE,
} from '../utils/chartTheme';
import DonutCenter from '../components/ui/DonutCenter';

const SHARE_COLORS = CHART_COLORS;

/** Legend below the SVG so long labels never overlap the donut. */
function SharePieLegend({ items = [], colors = SHARE_COLORS }) {
  if (!items.length) return null;
  return (
    <ul className="pie-legend pie-legend-grid" aria-label="Chart legend">
      {items.map((entry, idx) => (
        <li key={`${entry.name}-${idx}`} className="pie-legend-item" title={entry.name}>
          <span
            className="pie-legend-swatch"
            style={{ background: colors[idx % colors.length] }}
            aria-hidden
          />
          <span className="pie-legend-label">{entry.name}</span>
        </li>
      ))}
    </ul>
  );
}

const PAGE_SIZE = 50;
const POLL_MS = 30 * 60 * 1000; // matches backend 30-min cache TTL
/** Max rapid "building" polls before giving up (avoids endless domain-user spinner). */
const BUILDING_POLL_MAX = 8;

function money(v, currency = 'USD') {
  const sym = currency === 'INR' ? '\u20B9' : '$';
  const num = parseFloat(v || 0);
  return `${sym}${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function num(v) {
  return parseInt(v || 0).toLocaleString();
}

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeCountry(v) {
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v.filter(Boolean) : [v];
}

function summaryHasMetrics(summary) {
  return (toNumber(summary?.impressions) > 0) || (toNumber(summary?.revenue) > 0);
}

function overviewFiltersKey(filters = {}) {
  const list = (v) => (Array.isArray(v) ? v : (v != null && v !== '' ? [v] : []))
    .map((x) => String(x).trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',');
  return [
    String(filters.startDate || '').slice(0, 10),
    String(filters.endDate || '').slice(0, 10),
    list(filters.domain),
    list(filters.site),
    list(filters.domainName),
    list(filters.domainId),
    list(filters.country),
  ].join('|');
}

function inventoryQueryFromApplied(applied, { expandAll = false, assignedScope = null, optionLists = {} } = {}) {
  const n = normalizeInventorySelections(applied || {}, optionLists, { expandAll, assignedScope });
  return {
    domain: n.domain || [],
    site: n.site || [],
    domainName: n.domainName || [],
    domainId: n.domainId || [],
    country: Array.isArray(applied?.country) ? applied.country.filter(Boolean) : [],
  };
}

function priorQueryKey(startDate, endDate, applied, compareStart, compareEnd, normalizeOpts) {
  const inv = inventoryQueryFromApplied(applied, normalizeOpts);
  return [
    startDate || '',
    endDate || '',
    compareStart || '',
    compareEnd || '',
    (inv.domain || []).join(','),
    (inv.site || []).join(','),
    (inv.domainName || []).join(','),
    (inv.domainId || []).join(','),
    (inv.country || []).join(','),
  ].join('|');
}

/** True when a chart series has at least one positive value to plot. */
function buildEngagementSeries(rows = []) {
  const map = new Map();
  rows.forEach((row) => {
    const date = readValue(row, ['date', 'report_date', 'DATE', 'reportDate', 'period'], ['day']) || 'Unknown';
    if (!date) return;
    const entry = map.get(date) || { date, impressions: 0, clicks: 0, unfilled: 0 };
    entry.impressions += toNumber(readValue(row, ['impression', 'impressions', 'total_line_item_level_impressions'], ['impressionsTotal']));
    entry.clicks += toNumber(readValue(row, ['clicks', 'click', 'total_line_item_level_clicks'], ['clicksTotal']));
    entry.unfilled += toNumber(readValue(row, ['unfilled', 'unfilled_impressions', 'total_inventory_level_unfilled_impressions'], ['unfilledImpressions']));
    const ctrRaw = toNumber(readValue(row, ['ctr', 'total_line_item_level_ctr'], ['clickThroughRate']));
    const fillRaw = toNumber(readValue(row, ['fillRate', 'fill_rate', 'adxMatchRate'], ['fillRatePercent']));
    if (ctrRaw > 0) entry._ctrSum = (entry._ctrSum || 0) + (ctrRaw > 1 ? ctrRaw : ctrRaw * 100);
    if (fillRaw > 0) entry._fillSum = (entry._fillSum || 0) + (fillRaw > 1 ? fillRaw : fillRaw * 100);
    entry._count = (entry._count || 0) + 1;
    map.set(date, entry);
  });

  const series = Array.from(map.values())
    .map((entry) => {
      const impressions = entry.impressions;
      const clicks = entry.clicks;
      const unfilled = entry.unfilled;
      const ctr = impressions > 0
        ? +((clicks / impressions) * 100).toFixed(2)
        : (entry._count ? +((entry._ctrSum || 0) / entry._count).toFixed(2) : 0);
      const fillRate = (impressions + unfilled) > 0
        ? +((impressions / (impressions + unfilled)) * 100).toFixed(2)
        : (entry._count ? +((entry._fillSum || 0) / entry._count).toFixed(2) : 0);
      return {
        date: entry.date,
        impressions,
        clicks,
        unfilled,
        ctr,
        fillRate,
      };
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const hasSignal = series.some((item) => item.clicks > 0 || item.ctr > 0 || item.fillRate > 0 || item.unfilled > 0);
  return hasSignal ? series : [];
}

function hasChartData(series = [], valueKeys = ['value', 'revenue', 'impressions', 'ecpm', 'score']) {
  if (!Array.isArray(series) || !series.length) return false;
  return series.some((row) => {
    if (row == null || typeof row !== 'object') return toNumber(row) > 0;
    return valueKeys.some((k) => toNumber(row[k]) > 0);
  });
}

function readValue(row, keys = [], fallbackKeys = []) {
  if (!row || typeof row !== 'object') return null;
  const candidates = [...new Set([...keys, ...fallbackKeys].flatMap((key) => {
    const base = String(key || '').trim();
    return base ? [base, base.toLowerCase(), base.toUpperCase(), base.replace(/_/g, ' ')] : [];
  }))];

  const sources = [row, row.dimensions, row.metrics];
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const key of candidates) {
      const value = source[key];
      if (value != null && value !== '' && value !== '—') return value;
    }
  }
  return null;
}

function resolveLabel(row, keys = []) {
  const value = readValue(row, keys, ['label', 'name', 'title', 'id', 'site', 'siteUrl', 'gamSite', 'domain', 'domainName', 'siteName', 'adUnitName', 'appName', 'mobileAppName', 'campaignName', 'lineItemName', 'country', 'countryName', 'device', 'deviceName', 'channel', 'demandChannelName', 'programmaticChannelName']);
  if (value == null || value === '' || value === '—') return 'Uncategorized';
  const normalized = String(value).trim();
  if (!normalized || ['unknown', 'n/a', 'na', 'undefined', 'null', 'unavailable'].includes(normalized.toLowerCase())) return 'Uncategorized';
  return normalized;
}

function buildDailySeries(rows = [], trend = []) {
  const map = new Map();
  const hasRowMetrics = rows.some((row) => {
    const impressions = toNumber(readValue(row, ['impression', 'impressions', 'total_line_item_level_impressions'], ['impressionsTotal']));
    const revenue = toNumber(readValue(row, ['revenue', 'total_line_item_level_cpm_and_cpc_revenue'], ['earnings']));
    return impressions > 0 || revenue > 0;
  });

  // Only seed from network trend when filtered rows themselves have metrics.
  if (hasRowMetrics) {
    trend.forEach((item) => {
      const date = readValue(item, ['date', 'report_date', 'DATE', 'reportDate', 'period'], ['day']) || 'Unknown';
      if (!date) return;
      const entry = map.get(date) || { date, revenue: 0, impressions: 0 };
      entry.revenue += toNumber(item.earning ?? item.revenue ?? item.value ?? item.totalRevenue ?? item.amount);
      map.set(date, entry);
    });
  }

  rows.forEach((row) => {
    const date = readValue(row, ['date', 'report_date', 'DATE', 'reportDate', 'period'], ['day']) || 'Unknown';
    if (!date) return;
    const entry = map.get(date) || { date, revenue: 0, impressions: 0 };
    entry.impressions += toNumber(readValue(row, ['impression', 'impressions', 'total_line_item_level_impressions'], ['impressionsTotal']) ?? readValue(row, ['metrics.total_line_item_level_impressions'], []));
    if (entry.revenue === 0) {
      entry.revenue += toNumber(readValue(row, ['revenue', 'total_line_item_level_cpm_and_cpc_revenue'], ['earnings']));
    }
    map.set(date, entry);
  });

  const series = Array.from(map.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const hasSignal = series.some((item) => item.revenue > 0 || item.impressions > 0);
  return hasSignal ? series : [];
}

const SHARE_LABEL_FALLBACKS = {
  domain: ['gamDomain', 'DOMAIN', 'inv_domain'],
  site_name: ['siteName', 'siteUrl', 'gamSite', 'site', 'SITE_NAME'],
  ad_unit_name: ['adUnitName', 'ad_unit_name', 'AD_UNIT_NAME', 'site'],
  mobile_app_name: ['appName', 'mobileAppName', 'mobile_app_name', 'appId'],
  country_name: ['countryName', 'country', 'COUNTRY_NAME', 'COUNTRY', 'country_code', 'countryCode'],
  country: ['country_name', 'countryName', 'COUNTRY_NAME', 'COUNTRY'],
  COUNTRY_NAME: ['country_name', 'countryName', 'country'],
  device_category_name: ['DEVICE_CATEGORY_NAME', 'device', 'deviceCategory', 'mobile_device_name', 'deviceName'],
  DEVICE_CATEGORY_NAME: ['device_category_name', 'device', 'deviceCategory'],
  mobile_device_name: ['device_category_name', 'DEVICE_CATEGORY_NAME', 'device', 'deviceCategory', 'mobileDeviceName', 'deviceName', 'deviceType'],
  device: ['device_category_name', 'DEVICE_CATEGORY_NAME', 'deviceCategory', 'mobile_device_name'],
  programmatic_channel_name: ['programmaticChannelName', 'channel', 'trafficType', 'demandChannelName'],
  demand_channel_name: ['demandChannelName', 'channel', 'trafficType', 'programmaticChannelName'],
};

/** Map GAM device categories to Laptop / Mobile / Tablet for Device share. */
function friendlyDeviceName(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (/tablet|ipad/.test(s)) return 'Tablet';
  if (/smart.?phone|mobile|phone|feature.?phone|android|ios/.test(s)) return 'Mobile';
  if (/desktop|laptop|computer|pc|macintosh|windows/.test(s)) return 'Laptop';
  if (/connected.?tv|smart.?tv|set.?top|tv/.test(s)) return 'TV';
  return String(raw).trim();
}

/** Resolve a share-chart label using only the intended dimension keys (no cross-field bleed). */
function resolveShareLabel(row, keys = [], { deviceFriendly = false } = {}) {
  const expanded = [];
  (keys.length ? keys : ['domain', 'site', 'adUnitName', 'appName']).forEach((key) => {
    expanded.push(key);
    const extras = SHARE_LABEL_FALLBACKS[key];
    if (extras) expanded.push(...extras);
  });
  const value = readValue(row, expanded, []);
  if (value == null || value === '' || value === '—') return 'Uncategorized';
  const normalized = String(value).trim();
  if (!normalized || ['unknown', 'n/a', 'na', 'undefined', 'null', 'unavailable'].includes(normalized.toLowerCase())) {
    return 'Uncategorized';
  }
  if (deviceFriendly) return friendlyDeviceName(normalized) || normalized;
  return normalized;
}

function buildShareSeries(rows = [], keys = [], metricKey = 'revenue', opts = {}) {
  const limit = Math.max(1, Number(opts.topN) || 6);
  const allowed = Array.isArray(opts.allowedNames) && opts.allowedNames.length
    ? new Set(opts.allowedNames.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean))
    : null;
  const totals = new Map();
  rows.forEach((row) => {
    const label = resolveShareLabel(row, keys, opts);
    if (!label || label === 'Uncategorized') return;
    if (allowed && !allowed.has(label.toLowerCase())) return;
    let value = 0;
    if (metricKey === 'revenue') {
      value = toNumber(readValue(row, ['revenue', 'total_line_item_level_cpm_and_cpc_revenue', 'earning'], ['revenueTotal']));
    } else if (metricKey === 'impressions') {
      value = toNumber(readValue(row, ['impression', 'impressions', 'total_line_item_level_impressions'], ['impressionsTotal']));
    }
    if (value <= 0) return;
    totals.set(label, (totals.get(label) || 0) + value);
  });
  const ranked = Array.from(totals.entries())
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);
  // Show all when under the limit; otherwise top N + "Others".
  if (ranked.length <= limit) return ranked;
  const top = ranked.slice(0, limit);
  const rest = ranked.slice(limit).reduce((sum, item) => sum + item.value, 0);
  return rest > 0 ? [...top, { name: 'Others', value: rest }] : top;
}

/**
 * Revenue share by domain:
 * - fewer than 10 domains selected → show every selected domain
 * - 10 or more selected → show only the top 10 by revenue (no "Others")
 * - none selected → top 10 domains from the data
 */
function buildRevenueDomainShare(rows = [], selectedDomains = []) {
  const selected = (Array.isArray(selectedDomains) ? selectedDomains : [])
    .map((d) => String(d || '').trim())
    .filter(Boolean);
  const totals = new Map(); // lowercase → { name, value }

  rows.forEach((row) => {
    const label = resolveShareLabel(row, ['domain', 'inv_domain', 'gamDomain', 'DOMAIN']);
    if (!label || label === 'Uncategorized') return;
    const value = toNumber(readValue(row, ['revenue', 'total_line_item_level_cpm_and_cpc_revenue', 'earning'], ['revenueTotal']));
    if (value <= 0) return;
    const key = label.toLowerCase();
    const prev = totals.get(key) || { name: label, value: 0 };
    prev.value += value;
    totals.set(key, prev);
  });

  if (selected.length > 0) {
    const bySelection = selected.map((sel) => {
      const hit = totals.get(sel.toLowerCase());
      return { name: hit?.name || sel, value: hit?.value || 0 };
    });
    if (selected.length < 10) {
      // Show all selected domains (keep selection order).
      return bySelection;
    }
    // 10+: only top 10 by revenue among the selection.
    return bySelection
      .slice()
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
  }

  return Array.from(totals.values())
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);
}

function withDailyEcpm(series = []) {
  return (Array.isArray(series) ? series : []).map((item) => {
    const revenue = toNumber(item.revenue);
    const impressions = toNumber(item.impressions);
    return {
      ...item,
      revenue,
      impressions,
      ecpm: impressions > 0 ? +((revenue / impressions) * 1000).toFixed(2) : 0,
    };
  });
}

function buildSiteRevenueShare(rows = [], limit = 10) {
  return buildShareSeries(rows, [
    'site_name', 'siteName', 'gamSite', 'siteUrl', 'inv_site', 'SITE_NAME',
  ], 'revenue', { topN: limit });
}

function formatMetricValue(key, value, currency = 'USD') {
  if (key === 'ctr' || key === 'viewability') {
    const percent = value > 1 ? value : value * 100;
    return `${percent.toFixed(2)}%`;
  }
  if (key === 'ecpm') return money(value, currency);
  return `${Number(value || 0).toLocaleString()}`;
}

function DashboardView() {
  const outlet = useOutletContext() || {};
  const networks = Array.isArray(outlet.accountNetworks) ? outlet.accountNetworks : [];
  const viewClientId = outlet.viewClientId || null;
  const mergeNetworkIds = Array.isArray(outlet.mergeNetworkIds) ? outlet.mergeNetworkIds : null;
  return (
    <DashboardSingle
      networks={networks}
      viewClientId={viewClientId}
      mergeNetworkIds={mergeNetworkIds}
    />
  );
}

function DashboardSingle({ networks = [], viewClientId = null, mergeNetworkIds = null }) {
  const dispatch = useDispatch();
  const { has, visibility: clientVis, user } = usePermissions();
  const canGenerate = has('canGenerateReports');
  const inventoryScope = getAssignedInventoryScope(user);
  const inventoryAssigned = hasAssignedInventory(user);
  const filterVisibility = getAssignedFilterVisibility(user);
  const savedRaw = useSelector((s) => s.reports?.dashboard);
  // Require matching clientId — never hydrate KPIs from another GAM network.
  const saved = (
    (!savedRaw?.userId || savedRaw.userId === user?.id)
    && user?.clientId
    && savedRaw?.clientId
    && String(savedRaw.clientId) === String(user.clientId)
  ) ? savedRaw : null;
  const { networkInfo } = useOutletContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const dateRestriction = useMemo(() => getDateRestriction(user), [user]);
  const todayInit = useMemo(() => defaultReportRangeForUser(user), [user]);
  const initDates = useMemo(() => initialReportDatesForUser(user, saved), [user, saved]);
  const visiblePresets = useMemo(
    () => (isFixedDateRestriction(dateRestriction)
      ? []
      : allowedDatePresets(dateRestriction, DATE_PRESETS)),
    [dateRestriction]
  );
  const dateFilterLocked = Boolean(isFixedDateRestriction(dateRestriction));
  const savedInv = saved ? {
    domain: saved.domain, site: saved.site, domainName: saved.domainName, domainId: saved.domainId,
  } : {};
  const invDraft = initialInventoryDraft(user, savedInv);
  const scopedAutoLoad = shouldAutoLoadScopedInventory(user);
  const defaultApplied = { ...todayInit, ...EMPTY_INVENTORY_FILTERS };
  // Restore Redux cache on remount (page switch) — do not require filterApplied.
  const cacheFresh = isReportCacheFresh(saved, POLL_MS, { clientId: user?.clientId });

  const [preset, setPreset] = useState(() => saved?.preset ?? 'today');
  const [startDate, setStartDate] = useState(() => initDates.startDate);
  const [endDate, setEndDate] = useState(() => initDates.endDate);
  const [domainName, setDomainName] = useState(() => (
    saved?.domainName ?? invDraft.domainName
  ));
  const [domainId, setDomainId] = useState(() => (
    saved?.domainId ?? invDraft.domainId
  ));
  const [domain, setDomain] = useState(() => (
    saved?.domain ?? invDraft.domain
  ));
  const [site, setSite] = useState(() => (
    saved?.site ?? invDraft.site
  ));
  const [country, setCountry] = useState(() => normalizeCountry(saved?.country));
  const [countryOptions, setCountryOptions] = useState([]);
  const [countryLoading, setCountryLoading] = useState(true);
  const countryMultiOptions = useMemo(
    () => countryOptions.map((c) => ({ value: String(c.id), label: c.name })),
    [countryOptions]
  );
  const [catalog, setCatalog] = useState([]);
  const [catalogLists, setCatalogLists] = useState({ domainRoots: [], siteHosts: [], sitesByDomain: {}, adUnitsByHost: {}, appIds: [] });
  const [noDomainsAssigned, setNoDomainsAssigned] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [applied, setApplied] = useState(() => {
    if (scopedAutoLoad) {
      const dates = {
        startDate: saved?.applied?.startDate || saved?.startDate || todayInit.startDate,
        endDate: saved?.applied?.endDate || saved?.endDate || todayInit.endDate,
      };
      if (saved?.applied && draftHasInventorySelection(saved.applied)) {
        return { ...buildScopedDashboardApplied(user, dates), ...saved.applied, ...dates };
      }
      return buildScopedDashboardApplied(user, dates);
    }
    if (saved?.applied) return saved.applied;
    return defaultApplied;
  });
  const [filterApplied, setFilterApplied] = useState(() => {
    // Domain users always start with assigned inventory applied (overview + table).
    if (scopedAutoLoad) return true;
    if (saved?.filterApplied != null) return saved.filterApplied;
    // Admin / unscoped: date range is enough — load table on open (no Reset needed).
    return true;
  });

  const isMultiNetwork = networks.length > 1;
  // Domain users with 2+ networks: one combined Dashboard (no sidebar switch).
  const mergeIds = useMemo(() => {
    if (isAdmin(user)) return null;
    const ids = (mergeNetworkIds?.length
      ? mergeNetworkIds
      : networks.map((n) => n.id)
    ).map((id) => String(id || '').trim()).filter(Boolean);
    return ids.length > 1 ? [...new Set(ids)] : null;
  }, [user, mergeNetworkIds, networks]);
  const mergeCacheKey = mergeIds ? `merge:${[...mergeIds].sort().join(',')}` : null;
  const activeClientId = mergeCacheKey || viewClientId || user?.clientId || null;
  const overviewClientId = activeClientId;
  const tableClientId = activeClientId;
  // ROI (/roi/summary) has no merged-network view of its own today — show it only for a
  // single resolved network, same guard the existing overview/table calls already use.
  const isMultiNetworkView = Boolean(mergeIds?.length);
  const roiClientId = overviewClientId && !String(overviewClientId).startsWith('merge:')
    ? overviewClientId
    : null;
  const overviewCacheRef = useRef(new Map());
  const detailCacheRef = useRef(new Map());

  // Always paint last known KPIs/table on remount — avoid loading flash when switching pages.
  const [overviewData, setOverviewData] = useState(() => saved?.overviewData ?? null);
  const [detailData, setDetailData] = useState(() => saved?.detailData ?? null);
  const [priorOverview, setPriorOverview] = useState(null);
  const [priorDetail, setPriorDetail] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(() => !saved?.overviewData?.summary);
  const [detailLoading, setDetailLoading] = useState(() => {
    if (saved?.detailData?.summary || (Array.isArray(saved?.detailData?.rows) && saved.detailData.rows.length)) {
      return false;
    }
    // Always show table loading for anyone who can generate reports.
    return Boolean(canGenerate);
  });
  const [error, setError] = useState(null);
  // Finance KPIs (Spend/Profit/ROI) and Top Apps by Profit — fed by the existing /roi/summary
  // endpoint, independent of the GAM overview/detail fetches above.
  const [roiSummary, setRoiSummary] = useState(null);
  const [roiPrevSummary, setRoiPrevSummary] = useState(null);
  const [roiBreakdown, setRoiBreakdown] = useState(null);
  const [roiLoading, setRoiLoading] = useState(false);
  const [roiBreakdownLoading, setRoiBreakdownLoading] = useState(false);
  const [roiFetchFailed, setRoiFetchFailed] = useState(false);
  const [page, setPage] = useState(() => saved?.page ?? 1);
  const [search, setSearch] = useState(() => saved?.search ?? '');
  const [lastUpdated, setLastUpdated] = useState(() => saved?.lastUpdated ?? null);
  const [fetchedAt, setFetchedAt] = useState(() => saved?.fetchedAt ?? null);
  // More Filters (Ad Unit / App) disclosure — collapsed by default, mirrors Reporting's pattern.
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(() => saved?.breakdownOpen ?? false);
  // Auto-reveal once Ad Unit / App already hold a selection (assigned scope, saved filter,
  // recent filter, or restored session) so it's never hidden-but-active.
  useEffect(() => {
    if (domainName?.length || domainId?.length) setMoreFiltersOpen(true);
  }, [domainName, domainId]);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [slowDetail, setSlowDetail] = useState(false);
  const [tableDensity, setTableDensity] = useState(() => {
    try {
      return localStorage.getItem('adnexus.tableDensity:dashboard') === 'compact' ? 'compact' : 'comfortable';
    } catch {
      return 'comfortable';
    }
  });
  const [trendMetric, setTrendMetric] = useState('all');
  const [compareMode, setCompareMode] = useState(() => loadComparePrefs(user?.id).mode);
  const [compareStart, setCompareStart] = useState(() => loadComparePrefs(user?.id).startDate);
  const [compareEnd, setCompareEnd] = useState(() => loadComparePrefs(user?.id).endDate);
  const [recentFilters, setRecentFilters] = useState(() => getRecentFilters(user?.id));
  const isNarrow = useMedia('(max-width: 768px)');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(true);
  const pollRef = useRef(null);
  const filterPanelRef = useRef(null);
  // Skip network on remount only when Redux has real table rows for this page.
  const skipOverviewRef = useRef(Boolean(cacheFresh && summaryHasMetrics(saved?.overviewData?.summary)));
  const skipDetailRef = useRef(Boolean(
    cacheFresh
    && (
      summaryHasMetrics(saved?.detailData?.summary)
      || (Array.isArray(saved?.detailData?.rows) && saved.detailData.rows.some((r) => {
        const impressions = Number(r?.impression ?? r?.impressions ?? 0) || 0;
        const revenue = Number(r?.revenue ?? 0) || 0;
        return impressions > 0 || revenue > 0;
      }))
    )
  ));
  const staleSilentOverviewRef = useRef(Boolean(
    saved?.fetchedAt && !cacheFresh && saved?.overviewData?.summary
  ));
  const staleSilentDetailRef = useRef(Boolean(
    saved?.fetchedAt && !cacheFresh && saved?.detailData
  ));
  const slowTimerRef = useRef(null);
  const detailAbortRef = useRef(null);
  const detailInFlightRef = useRef(false);
  const detailDataRef = useRef(detailData);
  const overviewAbortRef = useRef(null);
  const overviewInFlightRef = useRef(false);
  const overviewDataRef = useRef(overviewData);
  const overviewFiltersKeyRef = useRef('');
  const buildingPollCountRef = useRef(0);
  const shareHydratedRef = useRef(false);
  const undoSnapRef = useRef(null);
  const skipPrefsSaveRef = useRef(true);

  useEffect(() => {
    skipPrefsSaveRef.current = true;
    setRecentFilters(getRecentFilters(user?.id));
    const prefs = loadComparePrefs(user?.id);
    setCompareMode(prefs.mode);
    setCompareStart(prefs.startDate);
    setCompareEnd(prefs.endDate);
  }, [user?.id]);

  useEffect(() => {
    if (skipPrefsSaveRef.current) {
      skipPrefsSaveRef.current = false;
      return;
    }
    saveComparePrefs(user?.id, { mode: compareMode, startDate: compareStart, endDate: compareEnd });
  }, [user?.id, compareMode, compareStart, compareEnd]);

  useEffect(() => {
    try {
      localStorage.setItem('adnexus.tableDensity:dashboard', tableDensity);
    } catch {
      /* ignore */
    }
  }, [tableDensity]);

  useEffect(() => {
    setMobileFiltersOpen(!isNarrow);
  }, [isNarrow]);

  useEffect(() => {
    if (shareHydratedRef.current) return;
    shareHydratedRef.current = true;
    const viewId = searchParams.get('view');
    if (viewId) {
      const found = getSavedFilters(SAVED_FILTERS_PAGES.dashboard, user?.id).find((f) => f.id === viewId);
      if (found?.snapshot) {
        const snap = found.snapshot;
        if (snap.domain) setDomain(snap.domain);
        if (snap.site) setSite(snap.site);
        if (snap.domainName) setDomainName(snap.domainName);
        if (snap.domainId) setDomainId(snap.domainId);
      }
    }
    const shared = parseReportShare(searchParams);
    if (shared) {
      if (shared.preset && shared.preset !== 'custom') {
        const r = clampPresetRange(shared.preset, dateRestriction);
        setPreset(shared.preset);
        setStartDate(r.startDate);
        setEndDate(r.endDate);
        setApplied((prev) => ({
          ...prev,
          startDate: r.startDate,
          endDate: r.endDate,
          domain: shared.domain?.length ? shared.domain : prev.domain,
          site: shared.site?.length ? shared.site : prev.site,
          domainName: shared.domainName?.length ? shared.domainName : prev.domainName,
          domainId: shared.domainId?.length ? shared.domainId : prev.domainId,
        }));
        if (shared.domain?.length) setDomain(shared.domain);
        if (shared.site?.length) setSite(shared.site);
        if (shared.domainName?.length) setDomainName(shared.domainName);
        if (shared.domainId?.length) setDomainId(shared.domainId);
        setFilterApplied(true);
        return;
      }
      if (shared.startDate && shared.endDate) {
        const r = clampDateRange(shared.startDate, shared.endDate, dateRestriction);
        setPreset(shared.preset || 'custom');
        setStartDate(r.startDate);
        setEndDate(r.endDate);
        setApplied((prev) => ({
          ...prev,
          ...r,
          domain: shared.domain?.length ? shared.domain : prev.domain,
          site: shared.site?.length ? shared.site : prev.site,
          domainName: shared.domainName?.length ? shared.domainName : prev.domainName,
          domainId: shared.domainId?.length ? shared.domainId : prev.domainId,
        }));
        if (shared.domain?.length) setDomain(shared.domain);
        if (shared.site?.length) setSite(shared.site);
        if (shared.domainName?.length) setDomainName(shared.domainName);
        if (shared.domainId?.length) setDomainId(shared.domainId);
        setFilterApplied(true);
      }
      return;
    }
    if (viewId) return;
    const last = getLastPageFilters(LAST_FILTER_PAGES.dashboard, user?.id);
    if (!last?.startDate || !last?.endDate) return;
    const r = clampDateRange(last.startDate, last.endDate, dateRestriction);
    setPreset(last.preset || 'custom');
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    if (last.domain?.length) setDomain(last.domain);
    if (last.site?.length) setSite(last.site);
    if (last.domainName?.length) setDomainName(last.domainName);
    if (last.domainId?.length) setDomainId(last.domainId);
    setApplied((prev) => ({
      ...prev,
      ...r,
      domain: last.domain?.length ? last.domain : prev.domain,
      site: last.site?.length ? last.site : prev.site,
      domainName: last.domainName?.length ? last.domainName : prev.domainName,
      domainId: last.domainId?.length ? last.domainId : prev.domainId,
    }));
    if (
      last.domain?.length
      || last.site?.length
      || last.domainName?.length
      || last.domainId?.length
    ) {
      setFilterApplied(true);
      // Last filters may differ from Redux-painted KPIs — force a network refresh.
      skipOverviewRef.current = false;
      skipDetailRef.current = false;
    }
  }, [searchParams, user?.id, dateRestriction]);

  useEffect(() => {
    const onCleared = () => setRecentFilters([]);
    window.addEventListener(RECENT_FILTERS_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(RECENT_FILTERS_CLEARED_EVENT, onCleared);
  }, []);

  useEffect(() => {
    if (!dateRestriction) return;
    if (dateFilterLocked) {
      setStartDate(dateRestriction.startDate);
      setEndDate(dateRestriction.endDate);
      return;
    }
    if (!isCustomRangeIncomplete(preset, startDate, endDate)) {
      const r = clampDateRange(startDate, endDate, dateRestriction);
      if (r.startDate !== startDate || r.endDate !== endDate) {
        setStartDate(r.startDate);
        setEndDate(r.endDate);
      }
    }
    if (!isPresetAllowedForRestriction(preset, dateRestriction) && preset !== 'custom') {
      setPreset('custom');
    }
  }, [dateRestriction, dateFilterLocked]);

  const inventoryDraft = useMemo(
    () => ({ domain, site, domainName, domainId }),
    [domain, site, domainName, domainId]
  );
  const canApplyInventory = !filterVisibility.isScopedUser
    || scopedAutoLoad
    || draftHasInventorySelection(inventoryDraft);
  const customDatesIncomplete = isCustomRangeIncomplete(preset, startDate, endDate);

  const scopedNormOpts = useMemo(() => ({
    expandAll: !!filterVisibility.isScopedUser,
    assignedScope: inventoryScope,
  }), [filterVisibility.isScopedUser, inventoryScope]);

  const buildOverviewFiltersForState = useCallback((appliedSnapshot, filterAppliedSnapshot) => {
    const dates = committedReportDates({
      preset,
      filterApplied: filterAppliedSnapshot,
      applied: appliedSnapshot,
      startDate: appliedSnapshot?.startDate ?? startDate,
      endDate: appliedSnapshot?.endDate ?? endDate,
      fallback: todayInit,
    });
    const countryList = Array.isArray(appliedSnapshot?.country) ? appliedSnapshot.country.filter(Boolean) : [];
    if (!filterAppliedSnapshot || !hasInventoryFilterSelection(appliedSnapshot)) {
      return countryList.length ? { ...dates, country: countryList } : dates;
    }
    const normalized = normalizeInventorySelections(appliedSnapshot || {}, {}, scopedNormOpts);
    const { domain, site, domainName, domainId } = normalized;
    if (!domain?.length && !site?.length && !domainName?.length && !domainId?.length && !countryList.length) {
      return dates;
    }
    return { ...dates, domain, site, domainName, domainId, ...(countryList.length ? { country: countryList } : {}) };
  }, [preset, startDate, endDate, todayInit, scopedNormOpts]);

  // Overview KPIs: full assigned scope by default; after Apply Filter, same inventory filters as chart/table.
  const overviewFilters = useMemo(
    () => buildOverviewFiltersForState(applied, filterApplied),
    [applied, filterApplied, buildOverviewFiltersForState]
  );
  const overviewQueryKey = useMemo(() => overviewFiltersKey(overviewFilters), [overviewFilters]);

  const loadOverview = useCallback(async (filtersOverride, silent = false) => {
    const filters = filtersOverride ?? overviewFilters;
    const key = `${overviewFiltersKey(filters)}|${overviewClientId || ''}`;
    // Coalesce: never stampede identical overview requests (domain-user remounts / Strict Mode).
    if (overviewInFlightRef.current && overviewFiltersKeyRef.current === key) return;
    // Range/filter change may abort; same-key background refresh must not.
    if (!silent && overviewAbortRef.current && overviewFiltersKeyRef.current !== key) {
      overviewAbortRef.current.abort();
    } else if (!silent && overviewInFlightRef.current) {
      return;
    }
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    overviewAbortRef.current = ac;
    overviewInFlightRef.current = true;
    overviewFiltersKeyRef.current = key;
    // Keep showing existing KPIs while refreshing — only skeleton on first load.
    const hasCached = summaryHasMetrics(overviewDataRef.current?.summary)
      || overviewDataRef.current?.summary != null;
    if (!silent && !hasCached) setOverviewLoading(true);
    setError(null);
    try {
      let res;
      if (mergeIds?.length) {
        const parts = await Promise.all(
          mergeIds.map((id) => reportsAPI.getDashboardOverview(filters, {
            ...(ac ? { signal: ac.signal } : {}),
            clientId: id,
          }).catch(() => null))
        );
        if (ac?.signal?.aborted) return;
        res = mergeOverviewResponses(parts);
        if (!res) {
          setError('Could not load overview metrics for your assigned networks.');
          return;
        }
      } else {
        res = await reportsAPI.getDashboardOverview(filters, {
          ...(ac ? { signal: ac.signal } : {}),
          ...(overviewClientId && !String(overviewClientId).startsWith('merge:')
            ? { clientId: overviewClientId }
            : {}),
        });
      }
      if (ac?.signal?.aborted) return;
      setOverviewData((prev) => {
        const nextHas = summaryHasMetrics(res?.summary);
        const prevHas = summaryHasMetrics(prev?.summary);
        // Empty/building race must not wipe KPIs already shown for this query.
        // Never keep prev when the response has real metrics (network switch / fresh rollup).
        if (nextHas) {
          const next = { ...res, _queryKey: key, _clientId: overviewClientId };
          overviewDataRef.current = next;
          if (overviewClientId) overviewCacheRef.current.set(String(overviewClientId), next);
          return next;
        }
        if (!nextHas && prevHas && prev?._queryKey === key) {
          if (res?.status === 'building' || res?.status === 'partial') {
            return {
              ...prev,
              status: res.status,
              coverage: res.coverage ?? prev.coverage,
            };
          }
          // Transient miss (no status / skipped grain) — keep previous.
          if (res?.status !== 'ready') return prev;
        }
        const next = { ...res, _queryKey: key, _clientId: overviewClientId };
        overviewDataRef.current = next;
        if (overviewClientId) overviewCacheRef.current.set(String(overviewClientId), next);
        return next;
      });
      setLastUpdated(nowTimeInTZ());
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || ac?.signal?.aborted) return;
      logErrorForDebug(err, 'Dashboard overview');
      setError(getUserFacingMessage(err, 'Could not load overview metrics. Please try again.'));
    } finally {
      if (overviewAbortRef.current === ac) overviewInFlightRef.current = false;
      if (!silent && overviewAbortRef.current === ac) setOverviewLoading(false);
    }
  }, [overviewFilters, overviewClientId, mergeIds]);

  // Keep ref in sync for loadOverview coalesce / empty-overwrite guards.
  useEffect(() => {
    overviewDataRef.current = overviewData;
  }, [overviewData]);

  useEffect(() => {
    detailDataRef.current = detailData;
  }, [detailData]);

  const currency = overviewData?.summary?.currency || overviewData?.currency
    || detailData?.summary?.currency || networkInfo?.currencyCode || 'USD';

  const detailGenRef = useRef(0);

  /** Network + filtered charts — load for current dates; inventory filters refine. */
  const loadDetail = useCallback(async (silent = false) => {
    if (silent && detailInFlightRef.current) return;
    if (!silent && detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailInFlightRef.current = false;
    } else if (!silent && detailInFlightRef.current) {
      return;
    }
    const gen = ++detailGenRef.current;
    const expectedClientId = tableClientId || user?.clientId || null;
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    detailAbortRef.current = ac;
    detailInFlightRef.current = true;
    if (!silent && !detailDataRef.current) {
      setDetailLoading(true);
      setSlowDetail(false);
      clearTimeout(slowTimerRef.current);
      slowTimerRef.current = setTimeout(() => setSlowDetail(true), 4000);
    }
    setError(null);
    try {
      const dates = {
        startDate: applied?.startDate || startDate,
        endDate: applied?.endDate || endDate,
      };
      const inv = normalizeInventorySelections(applied || {}, {}, scopedNormOpts);
      // Compact dashboard payload (SQL charts + capped table). Do NOT request allRows —
      // wide ranges were shipping 100k–700k grain rows and freezing the UI.
      let res;
      if (mergeIds?.length) {
        const byId = new Map((networks || []).map((n) => [String(n.id), n]));
        const parts = await Promise.all(
          mergeIds.map(async (id) => {
            try {
              const part = await reportsAPI.getDashboard({ ...dates, ...inv }, {
                ...(ac ? { signal: ac.signal } : {}),
                clientId: id,
              });
              if (!part) return null;
              const net = byId.get(String(id));
              return {
                ...part,
                _clientId: id,
                _networkName: net?.name || net?.networkCode || id,
              };
            } catch {
              return null;
            }
          })
        );
        if (ac?.signal?.aborted) return;
        if (gen !== detailGenRef.current) return;
        res = mergeDashboardResponses(parts);
        if (!res) {
          setError('Could not load the chart and breakdown for your assigned networks.');
          setDetailData(null);
          return;
        }
      } else {
        const singleClientId = expectedClientId && !String(expectedClientId).startsWith('merge:')
          ? expectedClientId
          : null;
        res = await reportsAPI.getDashboard({ ...dates, ...inv }, {
          ...(ac ? { signal: ac.signal } : {}),
          ...(singleClientId ? { clientId: singleClientId } : {}),
        });
      }
      if (ac?.signal?.aborted) return;
      // Drop late responses after Reset / network switch.
      if (gen !== detailGenRef.current) return;
      if (
        !mergeIds?.length
        && expectedClientId
        && tableClientId
        && String(expectedClientId) !== String(tableClientId)
      ) return;
      // Do NOT reject when viewClientId (sidebar) differs from JWT user.clientId —
      // multi-network view uses X-Gam-Client-Id on purpose.
      const ovRev = Number(overviewDataRef.current?.summary?.revenue
        ?? overviewDataRef.current?.summary?.selectRange ?? 0) || 0;
      const detailRev = Number(res?.summary?.revenue ?? res?.summary?.selectRange ?? 0) || 0;
      const concrete = hasConcreteInventoryFilterSelection(applied);
      if (
        !mergeIds?.length
        && !concrete
        && ovRev > 0
        && detailRev > 0
        && detailRev > ovRev * 5
        && String(overviewClientId || '') === String(expectedClientId || '')
      ) {
        logErrorForDebug(
          { message: `Discarded dashboard detail revenue=${detailRev} vs overview=${ovRev}` },
          'Dashboard detail tenant mismatch'
        );
        startTransition(() => {
          setDetailData(null);
          detailDataRef.current = null;
        });
        return;
      }
      startTransition(() => {
        const next = { ...res, _clientId: expectedClientId };
        setDetailData(next);
        detailDataRef.current = next;
        if (expectedClientId) detailCacheRef.current.set(String(expectedClientId), next);
        setLastUpdated(nowTimeInTZ());
        setFetchedAt(Date.now());
      });
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || ac?.signal?.aborted) return;
      if (gen !== detailGenRef.current) return;
      logErrorForDebug(err, 'Dashboard detail');
      const status = err?.status ?? err?.response?.status ?? null;
      // Auth/permission / timeout / server errors — show error. Only treat empty
      // filter combos (2xx with empty body is handled above) as warn card.
      if (
        status === 401
        || status === 403
        || status === 503
        || status === 502
        || status === 504
        || status === 500
        || err?.isTimeout
        || err?.code === 'ECONNABORTED'
        || err?.code === 'ERR_NETWORK'
      ) {
        setError(getUserFacingMessage(
          err,
          'Could not load the chart and breakdown table. Try Apply Filter again or use a shorter date range.'
        ));
        setDetailData(null);
      } else {
        setError(null);
        const skipped = [];
        if (applied?.domain?.length) skipped.push('Domain name');
        if (applied?.site?.length) skipped.push('Site');
        if (applied?.domainName?.length) skipped.push('Ad Unit');
        if (applied?.domainId?.length) skipped.push('App ID');
        startTransition(() => {
          setDetailData({
            rows: [],
            summary: { impressions: 0, revenue: 0, ecpm: 0, viewability: 0 },
            trend: [],
            charts: { revenue: [], device: [], country: [], performance: [] },
            reportWarning: 'incompatible',
            reportWarningSkipped: skipped,
            _clientId: expectedClientId,
          });
          setLastUpdated(nowTimeInTZ());
          setFetchedAt(Date.now());
        });
      }
    } finally {
      if (detailAbortRef.current === ac) detailInFlightRef.current = false;
      if (!silent && detailAbortRef.current === ac) {
        setDetailLoading(false);
        setSlowDetail(false);
        clearTimeout(slowTimerRef.current);
      }
    }
  }, [applied, startDate, endDate, scopedNormOpts, user?.clientId, tableClientId, overviewClientId, isMultiNetwork, mergeIds, networks]);

  useEffect(() => () => {
    detailAbortRef.current?.abort();
    overviewAbortRef.current?.abort();
    // An aborted request never reaches its `finally`, so clear the in-flight flags here. Otherwise a remount (React
    // dev double-mount, or switching the report timezone) skips its first load as "already in flight" and the
    // overview stays at zero until the next filter change.
    overviewInFlightRef.current = false;
    detailInFlightRef.current = false;
    clearTimeout(slowTimerRef.current);
  }, []);

  const loadOverviewRef = useRef(loadOverview);
  const loadDetailRef = useRef(loadDetail);
  loadOverviewRef.current = loadOverview;
  loadDetailRef.current = loadDetail;

  // Soft network switch from sidebar — keep scroll, swap cache if present, refresh silently.
  // Skip when prev is null (first paint): avoid wiping the initial overview load.
  const viewClientIdRef = useRef(activeClientId);
  const filterAppliedRef = useRef(filterApplied);
  filterAppliedRef.current = filterApplied;
  useEffect(() => {
    const nextId = activeClientId;
    const prev = viewClientIdRef.current;
    viewClientIdRef.current = nextId;
    if (!prev || !nextId || String(prev) === String(nextId)) return;
    overviewAbortRef.current?.abort();
    detailAbortRef.current?.abort();
    detailGenRef.current += 1;
    const ovCached = overviewCacheRef.current.get(String(nextId));
    const detCached = detailCacheRef.current.get(String(nextId));
    if (ovCached) {
      setOverviewData(ovCached);
      overviewDataRef.current = ovCached;
      setOverviewLoading(false);
    } else {
      setOverviewData(null);
      overviewDataRef.current = null;
      setOverviewLoading(true);
    }
    if (detCached) {
      setDetailData(detCached);
      detailDataRef.current = detCached;
      setDetailLoading(false);
    } else {
      setDetailData(null);
      detailDataRef.current = null;
      if (canGenerate) setDetailLoading(true);
    }
    setPriorOverview(null);
    setPriorDetail(null);
    setCatalog([]);
    skipOverviewRef.current = false;
    skipDetailRef.current = false;
    loadOverviewRef.current(undefined, !!ovCached);
    if (canGenerate) loadDetailRef.current(!!detCached);
  }, [activeClientId, canGenerate]);

  // Legacy user.clientId change (session) — clear caches when JWT tenant moves.
  const sessionClientIdRef = useRef(user?.clientId);
  useEffect(() => {
    const nextId = user?.clientId || null;
    const prevId = sessionClientIdRef.current;
    sessionClientIdRef.current = nextId;
    if (!prevId || !nextId || String(prevId) === String(nextId)) return;
    overviewCacheRef.current.clear();
    detailCacheRef.current.clear();
  }, [user?.clientId]);

  // Overview always loads for the active dates/network (server applies domain-user scope).
  useEffect(() => {
    if (skipOverviewRef.current) {
      skipOverviewRef.current = false;
      setOverviewLoading(false);
      // Paint cache immediately, then silent-refresh so refresh never sticks on stale KPIs.
      loadOverviewRef.current(undefined, true);
      return;
    }
    if (staleSilentOverviewRef.current && overviewDataRef.current?.summary) {
      staleSilentOverviewRef.current = false;
      loadOverviewRef.current(undefined, true);
      return;
    }
    loadOverviewRef.current();
  }, [overviewQueryKey, overviewClientId]);

  useEffect(() => {
    if (!canGenerate) return;
    if (isCustomRangeIncomplete(preset, startDate, endDate)) return;
    if (skipDetailRef.current) {
      skipDetailRef.current = false;
      setDetailLoading(false);
      loadDetailRef.current(true);
      return;
    }
    if (staleSilentDetailRef.current && detailDataRef.current) {
      staleSilentDetailRef.current = false;
      loadDetailRef.current(true);
      return;
    }
    loadDetailRef.current();
    setPage(1);
  }, [filterApplied, overviewQueryKey, canGenerate, preset, startDate, endDate, tableClientId]);

  const compareRange = useMemo(
    () => resolveCompareRange(
      compareMode,
      applied?.startDate || startDate,
      applied?.endDate || endDate,
      { startDate: compareStart, endDate: compareEnd }
    ),
    [compareMode, applied?.startDate, applied?.endDate, startDate, endDate, compareStart, compareEnd]
  );
  const compareLabel = compareLabelFor(compareMode, compareRange);

  const compareKey = priorQueryKey(
    applied?.startDate || startDate,
    applied?.endDate || endDate,
    applied,
    compareRange?.startDate,
    compareRange?.endDate,
    scopedNormOpts
  );

  useEffect(() => {
    if (!canGenerate) {
      setPriorOverview(null);
      setPriorDetail(null);
      return undefined;
    }
    const prior = compareRange;
    if (!prior || !isPeriodAllowed(prior, dateRestriction)) {
      setPriorOverview(null);
      setPriorDetail(null);
      return undefined;
    }
    // Wait for primary overview to settle so compare doesn't stampede PG / flicker cards.
    if (overviewLoading && !summaryHasMetrics(overviewDataRef.current?.summary)) {
      return undefined;
    }
    let cancelled = false;
    (async () => {
      const inv = inventoryQueryFromApplied(applied, scopedNormOpts);
      const priorFilters = {
        ...inv,
        startDate: prior.startDate,
        endDate: prior.endDate,
      };
      try {
        let ov;
        if (mergeIds?.length) {
          const parts = await Promise.all(
            mergeIds.map((id) => reportsAPI.getDashboardOverview(priorFilters, { clientId: id }).catch(() => null))
          );
          ov = mergeOverviewResponses(parts);
        } else {
          const cid = overviewClientId && !String(overviewClientId).startsWith('merge:')
            ? overviewClientId
            : undefined;
          ov = await reportsAPI.getDashboardOverview(priorFilters, {
            ...(cid ? { clientId: cid } : {}),
          });
        }
        if (!cancelled) setPriorOverview(ov);
      } catch {
        /* keep last successful compare if this retry fails */
      }
      try {
        let dash;
        if (mergeIds?.length) {
          const parts = await Promise.all(
            mergeIds.map((id) => reportsAPI.getDashboard(priorFilters, { clientId: id }).catch(() => null))
          );
          dash = mergeDashboardResponses(parts);
        } else {
          const cid = tableClientId && !String(tableClientId).startsWith('merge:')
            ? tableClientId
            : undefined;
          dash = await reportsAPI.getDashboard(priorFilters, {
            ...(cid ? { clientId: cid } : {}),
          });
        }
        if (!cancelled) {
          setPriorDetail(dash);
          if (dash?.summary) setPriorOverview((prev) => prev || { summary: dash.summary });
        }
      } catch {
        /* keep last successful compare */
      }
    })();
    return () => { cancelled = true; };
  // Intentionally omit overview summary numbers — they were recreating this effect in a loop.
  }, [canGenerate, compareKey, dateRestriction, overviewClientId, tableClientId, mergeIds]);

  // Current-period ROI summary + breakdown (existing /roi/summary endpoint, unchanged).
  // countryTargetBreakdown feeds Top Apps by Profit; countryTargetDailyBreakdown feeds the
  // Revenue vs Ad Spend chart's real daily spend line — both already returned today.
  const roiStart = applied?.startDate || startDate;
  const roiEnd = applied?.endDate || endDate;
  useEffect(() => {
    if (!canGenerate || isMultiNetworkView || !roiStart || !roiEnd) {
      setRoiSummary(null);
      setRoiBreakdown(null);
      setRoiLoading(false);
      setRoiBreakdownLoading(false);
      return undefined;
    }
    let cancelled = false;
    const headerCfg = roiClientId ? { headers: { 'X-Gam-Client-Id': String(roiClientId) } } : undefined;
    setRoiLoading(true);
    setRoiBreakdownLoading(true);
    setRoiFetchFailed(false);
    roiAPI.summary({ start: roiStart, end: roiEnd, targetType: 'all', summaryOnly: '1' }, headerCfg)
      .then((res) => { if (!cancelled) setRoiSummary(res?.summary || null); })
      .catch((err) => {
        if (cancelled || err?.code === 'ERR_CANCELED') return;
        logErrorForDebug(err, 'Dashboard ROI summary');
        setRoiSummary(null);
        setRoiFetchFailed(true);
      })
      .finally(() => { if (!cancelled) setRoiLoading(false); });
    roiAPI.summary({ start: roiStart, end: roiEnd, targetType: 'all', breakdownOnly: '1' }, headerCfg)
      .then((res) => { if (!cancelled) setRoiBreakdown(res || null); })
      .catch((err) => {
        if (cancelled || err?.code === 'ERR_CANCELED') return;
        logErrorForDebug(err, 'Dashboard ROI breakdown');
        setRoiBreakdown(null);
      })
      .finally(() => { if (!cancelled) setRoiBreakdownLoading(false); });
    return () => { cancelled = true; };
  }, [canGenerate, isMultiNetworkView, roiStart, roiEnd, roiClientId]);

  // Prior-period ROI summary, for the Spend/Profit/ROI KPI deltas — uses the exact same
  // compareRange the rest of the Dashboard already computes, so every delta on the page
  // compares against the same window.
  useEffect(() => {
    if (!canGenerate || isMultiNetworkView) { setRoiPrevSummary(null); return undefined; }
    if (!compareRange || !isPeriodAllowed(compareRange, dateRestriction)) {
      setRoiPrevSummary(null);
      return undefined;
    }
    let cancelled = false;
    const headerCfg = roiClientId ? { headers: { 'X-Gam-Client-Id': String(roiClientId) } } : undefined;
    roiAPI.summary({
      start: compareRange.startDate,
      end: compareRange.endDate,
      targetType: 'all',
      summaryOnly: '1',
    }, headerCfg)
      .then((res) => { if (!cancelled) setRoiPrevSummary(res?.summary || null); })
      .catch(() => { if (!cancelled) setRoiPrevSummary(null); });
    return () => { cancelled = true; };
  }, [canGenerate, isMultiNetworkView, compareRange, dateRestriction, roiClientId]);

  useEffect(() => {
    if (!overviewData && !detailData) return;
    if (!canGenerate && !overviewData) return;
    const slimApplied = slimFiltersForPersist(applied || {});
    const slimDraft = slimFiltersForPersist({ domain, site, domainName, domainId });
    dispatch(saveReportPage({
      pageKey: 'dashboard',
      payload: {
        userId: user?.id,
        clientId: user?.clientId || null,
        applied: slimApplied,
        filterApplied,
        overviewData: overviewData
          ? {
            summary: overviewData.summary,
            visibility: overviewData.visibility,
            isMock: overviewData.isMock,
            status: overviewData.status,
          }
          : null,
        // Cap rows so sessionStorage stays usable; enough to paint table on remount.
        detailData: slimDetailForCache(detailData),
        catalog: [],
        fetchedAt,
        lastUpdated,
        preset,
        startDate,
        endDate,
        ...slimDraft,
        search,
        page,
        breakdownOpen: moreFiltersOpen,
        chipsExpanded,
      },
    }));
  }, [
    dispatch, user?.id, user?.clientId, applied, filterApplied, overviewData, detailData, catalog, fetchedAt, lastUpdated,
    preset, startDate, endDate, domain, site, domainName, domainId,
    search, page, moreFiltersOpen, chipsExpanded, canGenerate,
  ]);

  const applyCatalogResponse = useCallback((res) => {
    if (res?.rows?.length) setCatalog(res.rows);
    if (Array.isArray(res?.domainRoots) || Array.isArray(res?.siteHosts) || res?.sitesByDomain || res?.adUnitsByHost || res?.appPackages) {
      setCatalogLists({
        domainRoots: res.domainRoots || [],
        siteHosts: res.siteHosts || [],
        sitesByDomain: res.sitesByDomain || {},
        adUnitsByHost: res.adUnitsByHost || {},
        appIds: (res.appPackages || []).filter((id) => id && id !== '—'),
      });
    }
    if (typeof res?.noDomainsAssigned === 'boolean') setNoDomainsAssigned(res.noDomainsAssigned);
  }, []);

  const loadCatalog = useCallback(async (force = false) => {
    // Domain users: options come from assigned permissions already on the user — no network catalog wait.
    if (filterVisibility.isScopedUser) {
      setCatalogLoading(false);
      return;
    }
    if (!force && catalog.length) return;
    setCatalogLoading(true);
    try {
      const res = await reportsAPI.getFilterCatalog(activeClientId || user?.clientId);
      applyCatalogResponse(res);
    } catch (_) { /* filter options optional until opened */ }
    finally { setCatalogLoading(false); }
  }, [catalog.length, applyCatalogResponse, filterVisibility.isScopedUser, user?.clientId, activeClientId]);

  useEffect(() => {
    if (!canGenerate) return;
    if (filterVisibility.isScopedUser) {
      setCatalogLoading(false);
      return;
    }
    setCatalog([]);
    setCatalogLists({ domainRoots: [], siteHosts: [], sitesByDomain: {}, adUnitsByHost: {}, appIds: [] });
    loadCatalog(true);
  }, [canGenerate, user?.clientId, activeClientId, filterVisibility.isScopedUser]);

  // Lightweight country list for the Advanced Filters country picker (same endpoint Reporting uses).
  useEffect(() => {
    if (!canGenerate) return;
    reportsAPI.getCountries()
      .then((list) => setCountryOptions(Array.isArray(list) ? list : []))
      .catch(() => setCountryOptions([]))
      .finally(() => setCountryLoading(false));
  }, [canGenerate]);

  const selections = useMemo(
    () => ({
      domain: isAllSelection(domain) ? [] : (domain || []).filter((v) => v !== ALL_SENTINEL),
      site: isAllSelection(site) ? [] : (site || []).filter((v) => v !== ALL_SENTINEL),
      adUnit: isAllSelection(domainName) ? [] : (domainName || []).filter((v) => v !== ALL_SENTINEL),
      app: isAllSelection(domainId) ? [] : (domainId || []).filter((v) => v !== ALL_SENTINEL),
    }),
    [domain, site, domainName, domainId]
  );
  const { domainOptions: domainRootOptions, siteOptions, adUnitOptions, appOptions } = useMemo(
    () => buildFilterDropdownOptions({
      catalog,
      selections,
      domainRoots: catalogLists.domainRoots,
      siteHosts: catalogLists.siteHosts,
      sitesByDomain: catalogLists.sitesByDomain,
      adUnitsByHost: catalogLists.adUnitsByHost,
      selectedDomains: isAllSelection(domain) ? [] : domain,
      inventoryScope,
      independentAssignment: true,
      allowedDomains: inventoryScope?.allowedDomains ?? null,
      appIds: catalogLists.appIds,
    }),
    [catalog, selections, catalogLists, domain, inventoryScope, filterVisibility.isScopedUser]
  );
  // Domain users already have lists on the session — never show catalog "Loading…"
  const catalogBusy = !filterVisibility.isScopedUser && catalogLoading;

  const showNoDomainsNote = !isAdmin(user) && !inventoryAssigned;

  const handleDomainChange = useCallback((nextDomain) => {
    setDomain(nextDomain);
  }, []);

  const handleSiteChange = useCallback((nextSite) => {
    setSite(nextSite);
  }, []);

  const handleAdUnitChange = useCallback((nextAdUnit) => {
    setDomainName(nextAdUnit);
  }, []);

  const handleAppChange = useCallback((nextApp) => {
    setDomainId(nextApp);
  }, []);

  useEffect(() => {
    const overviewEmpty = !summaryHasMetrics(overviewData?.summary);
    const detailEmpty = !summaryHasMetrics(detailData?.summary);
    const waitingOnSync = (
      (overviewData?.status === 'building' && overviewEmpty)
      || (detailData?.status === 'building' && detailEmpty)
    );
    if (!waitingOnSync) buildingPollCountRef.current = 0;
    const allowBuildingPoll = waitingOnSync
      && buildingPollCountRef.current < BUILDING_POLL_MAX;
    const intervalMs = allowBuildingPoll ? 12_000 : POLL_MS;
    pollRef.current = setInterval(() => {
      if (allowBuildingPoll) buildingPollCountRef.current += 1;
      loadOverview(undefined, true);
      if (canGenerate && filterAppliedRef.current) loadDetail(true);
    }, intervalMs);
    return () => clearInterval(pollRef.current);
  // Do not depend on impression/revenue — that recreated the interval on every KPI update.
  }, [
    loadOverview,
    loadDetail,
    canGenerate,
    overviewData?.status,
    detailData?.status,
  ]);

  const applyPreset = (p) => {
    if (dateFilterLocked) return;
    if (dateRestriction && !isPresetAllowedForRestriction(p, dateRestriction)) return;
    setPreset(p);
    if (p === 'custom') {
      setStartDate('');
      setEndDate('');
      loadCatalog(true);
      return;
    }
    // Predefined range: update dates AND applied immediately → auto-triggers loadDetail + loadOverview.
    const r = clampPresetRange(p, dateRestriction);
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    setPage(1);
    setChipsExpanded(false);
    setOverviewData(null);
    overviewDataRef.current = null;
    setDetailData(null);
    detailDataRef.current = null;
    buildingPollCountRef.current = 0;
    // Keep current inventory filters (App ID / Domain / Site) — only swap dates.
    // Rebuilding scoped "all assigned" wiped narrowed App ID until Apply again.
    setApplied((prev) => ({
      ...prev,
      startDate: r.startDate,
      endDate: r.endDate,
    }));
    if (scopedAutoLoad || filterApplied || draftHasInventorySelection(inventoryDraft)) {
      setFilterApplied(true);
    }
  };

  const persistRecentFilter = useCallback(() => {
    const snapshot = slimFiltersForPersist({
      preset,
      startDate,
      endDate,
      domain,
      site,
      domainName,
      domainId,
      country,
    });
    setRecentFilters(saveRecentFilter(snapshot, user?.id));
  }, [preset, startDate, endDate, domain, site, domainName, domainId, country, user?.id]);

  const getSavedFilterSnapshot = useCallback(() => slimFiltersForPersist({
    domain,
    site,
    domainName,
    domainId,
    country,
  }), [domain, site, domainName, domainId, country]);

  const getPresetSnapshot = useCallback(() => filtersOnlySnapshot({
    domain: applied?.domain || domain,
    site: applied?.site || site,
    domainName: applied?.domainName || domainName,
    domainId: applied?.domainId || domainId,
    country: applied?.country || country,
  }), [
    applied, domain, site, domainName, domainId, country,
  ]);

  const handleApplySavedFilter = useCallback((snapshot) => {
    const nextDomain = snapshot.domain || [];
    const nextSite = snapshot.site || [];
    const nextDomainName = snapshot.domainName || [];
    const nextDomainId = snapshot.domainId || [];
    const nextCountry = normalizeCountry(snapshot.country);
    setDomain(nextDomain);
    setSite(nextSite);
    setDomainName(nextDomainName);
    setDomainId(nextDomainId);
    setCountry(nextCountry);
    setPage(1);
    setChipsExpanded(false);
    setOverviewData(null);
    setDetailData(null);
    // Keep the user's current date range — saved filters never restore dates.
    setApplied((prev) => ({
      ...prev,
      startDate,
      endDate,
      domain: nextDomain,
      site: nextSite,
      domainName: nextDomainName,
      domainId: nextDomainId,
      country: nextCountry,
    }));
    setFilterApplied(true);
  }, [startDate, endDate]);

  const applyFilter = () => {
    if (!canFilter) return;
    // Custom range: keep Apply enabled; fill any missing date with today (or the other bound).
    let sd = startDate;
    let ed = endDate;
    if (preset === 'custom') {
      const today = todayInTZ();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(sd || ''))) sd = /^\d{4}-\d{2}-\d{2}$/.test(String(ed || '')) ? ed : today;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ed || ''))) ed = /^\d{4}-\d{2}-\d{2}$/.test(String(sd || '')) ? sd : today;
      if (sd > ed) { const t = sd; sd = ed; ed = t; }
    }
    const dates = clampDateRange(sd, ed, dateRestriction);
    setStartDate(dates.startDate);
    setEndDate(dates.endDate);
    setPage(1);
    setDetailData(null);
    setOverviewData(null);
    // Keep Select-All sentinel in UI state; API calls normalize it to [] (no filter).
    // Scoped users with empty draft: apply full assigned inventory (matches "loads by default").
    let nextInv = { domainName, domainId, domain, site };
    if (scopedAutoLoad && !draftHasInventorySelection(nextInv)) {
      const scoped = buildScopedDashboardApplied(user, dates);
      nextInv = {
        domain: scoped.domain || [],
        site: scoped.site || [],
        domainName: scoped.domainName || [],
        domainId: scoped.domainId || [],
      };
    }
    const nextApplied = { ...dates, ...nextInv, country };
    setApplied(nextApplied);
    setFilterApplied(true);
    persistRecentFilter();
    saveLastPageFilters(LAST_FILTER_PAGES.dashboard, {
      preset,
      startDate: dates.startDate,
      endDate: dates.endDate,
      domain: nextInv.domain,
      site: nextInv.site,
      domainName: nextInv.domainName,
      domainId: nextInv.domainId,
      country,
    }, user?.id);
    setChipsExpanded(false);
    loadCatalog(true);
    const apiFilters = normalizeInventorySelections(nextApplied, {
      domainOptions: domainRootOptions,
      siteOptions,
      adUnitOptions,
      appOptions,
    }, scopedNormOpts);
    if (!hasInventoryFilterSelection(apiFilters) && isAdmin(user)) {
      loadOverview(buildOverviewFiltersForState(apiFilters, true));
    }
    const qs = encodeReportShare({
      preset,
      startDate: dates.startDate,
      endDate: dates.endDate,
      domain,
      site,
      domainName,
      domainId,
      country,
    });
    setSearchParams(qs ? new URLSearchParams(qs) : {}, { replace: true });
    const rangeLabel = dates.startDate === dates.endDate
      ? dates.startDate
      : `${dates.startDate} → ${dates.endDate}`;
    showToast({ message: `Loaded ${rangeLabel}`, replaceKey: 'filter-loaded' });
  };

  const appliedChips = useMemo(
    () => (filterApplied ? buildAppliedFilterChips(applied, {
      countryOptions,
      domainOptions: domainRootOptions,
      siteOptions,
      adUnitOptions,
      appOptions,
    }) : []),
    [filterApplied, applied, countryOptions, domainRootOptions, siteOptions, adUnitOptions, appOptions]
  );

  const displayChips = useMemo(() => appliedChips.filter((c) => c.id !== 'date-range'), [appliedChips]);

  const handleAddFilter = useCallback(() => {
    setMobileFiltersOpen(true);
    window.setTimeout(() => {
      const section = document.getElementById('dash-common-filters');
      if (!section) {
        filterPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      section.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const control = section.querySelector('.ms-control:not([disabled])');
      if (control && !section.querySelector('.ms-is-open')) {
        control.focus();
        control.click();
      }
    }, isNarrow && !mobileFiltersOpen ? 120 : 0);
  }, [isNarrow, mobileFiltersOpen]);

  const handleRemoveChip = useCallback((chip) => {
    if (chip.field === 'date') {
      const r = defaultReportRangeForUser(user);
      setPreset('today');
      setStartDate(r.startDate);
      setEndDate(r.endDate);
      const nextApplied = { ...applied, startDate: r.startDate, endDate: r.endDate };
      setApplied(nextApplied);
      setOverviewData(null);
      loadOverview(buildOverviewFiltersForState(nextApplied, filterApplied));
      return;
    }
    const draft = { startDate, endDate, domain, site, domainName, domainId, country };
    const { nextApplied, nextDraft } = removeFilterChip(applied, draft, chip, {
      countryOptions,
      domainOptions: domainRootOptions,
      siteOptions,
      adUnitOptions,
      appOptions,
    });
    setDomain(nextDraft.domain || []);
    setSite(nextDraft.site || []);
    setDomainName(nextDraft.domainName || []);
    setDomainId(nextDraft.domainId || []);
    setCountry(nextDraft.country || []);
    setApplied(nextApplied);
    setOverviewData(null);
    if (!hasInventoryFilterSelection(nextApplied)) {
      loadOverview(buildOverviewFiltersForState(nextApplied, filterApplied));
    }
  }, [
    startDate, endDate, domain, site, domainName, domainId, country, applied, user,
    filterApplied, buildOverviewFiltersForState, loadOverview,
    countryOptions, domainRootOptions, siteOptions, adUnitOptions, appOptions,
  ]);

  const reset = () => {
    undoSnapRef.current = {
      preset,
      startDate,
      endDate,
      domain,
      site,
      domainName,
      domainId,
      country,
      applied,
      filterApplied,
    };
    const r = defaultReportRangeForUser(user);
    setPreset('today');
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    setDomainName([]);
    setDomainId([]);
    setDomain([]);
    setSite([]);
    setCountry([]);
    setSearch('');
    setMoreFiltersOpen(false);
    setChipsExpanded(false);
    setFilterApplied(false);
    detailAbortRef.current?.abort();
    detailGenRef.current += 1;
    setDetailData(null);
    setOverviewData(null);
    overviewDataRef.current = null;
    detailDataRef.current = null;
    setPriorOverview(null);
    setPriorDetail(null);
    setFetchedAt(null);
    clearRecentFilters(user?.id);
    setRecentFilters([]);
    clearLastPageFilters(LAST_FILTER_PAGES.dashboard, user?.id);
    dispatch(saveReportPage({ pageKey: 'dashboard', payload: null }));
    const nextApplied = { ...r, ...EMPTY_INVENTORY_FILTERS };
    setApplied(nextApplied);
    setSearchParams({}, { replace: true });
    // Force fresh overview for the active network (do not wait on effect races).
    loadOverview(buildOverviewFiltersForState(nextApplied, false));
    showToast({
      message: 'Filters cleared',
      replaceKey: 'filter-status',
      actionLabel: 'Undo',
      onAction: () => {
        const snap = undoSnapRef.current;
        if (!snap) return;
        setPreset(snap.preset);
        setStartDate(snap.startDate);
        setEndDate(snap.endDate);
        setDomain(snap.domain || []);
        setSite(snap.site || []);
        setDomainName(snap.domainName || []);
        setDomainId(snap.domainId || []);
        setApplied(snap.applied);
        setFilterApplied(snap.filterApplied);
      },
    });
  };

  const handleCopyLink = async () => {
    await copyReportLink({
      preset,
      startDate: applied?.startDate || startDate,
      endDate: applied?.endDate || endDate,
      domain: applied?.domain || domain,
      site: applied?.site || site,
      domainName: applied?.domainName || domainName,
      domainId: applied?.domainId || domainId,
    });
    showToast({ message: 'Link copied — opens this exact report' });
  };

  const vis = {
    ...clientVis,
    ...(overviewData?.visibility || detailData?.visibility || {}),
  };
  const canFilter = vis.filters !== false;

  useReportHotkeys({
    enabled: canGenerate && canFilter,
    onApply: () => {
      applyFilter();
    },
    onReset: reset,
  });

  const hasInventoryFilter = filterApplied && hasInventoryFilterSelection(applied);
  // Select-All is network-wide — keep overview cards on tenant network_rollup, not detail.
  const hasConcreteInventoryFilter = filterApplied && hasConcreteInventoryFilterSelection(applied);
  const isScopedDashboardUser = !isAdmin(user);

  const mapDetailSummary = useCallback((s) => {
    if (!s) return null;
    return {
      impressions: s.impressions ?? 0,
      revenue: s.revenue ?? s.selectRange ?? 0,
      ecpm: s.ecpm ?? 0,
      viewability: s.viewability ?? 0,
      impressionsChange: s.impressionsChange ?? 0,
      revenueChange: s.revenueChange ?? 0,
      ecpmChange: s.ecpmChange ?? 0,
      viewabilityChange: s.viewabilityChange ?? 0,
      currency: s.currency || currency,
    };
  }, [currency]);

  const tableConfig = useMemo(
    () => resolveDashboardTableConfig(applied, filterApplied),
    [applied, filterApplied]
  );

  const tableColumns = useMemo(
    () => buildReportColumns(tableConfig.dimensions, tableConfig.metrics, vis),
    [tableConfig, vis]
  );

  const tableRows = useMemo(() => {
    if (!detailData) return [];
    const raw = detailData?.rows || [];
    const enriched = enrichReportRows(raw, tableConfig.dimensions, tableConfig.metrics, { useProxy: false });
    return aggregateRowsByColumns(enriched, tableColumns);
  }, [detailData, tableConfig, tableColumns]);

  const tableSummaryTotals = useMemo(() => {
    const hasConcreteSite = applied?.site?.length && !isAllSelection(applied.site);
    const truncated = detailData?.pagination?.truncated;
    const fromRows = tableRows.length ? summarizeRowsForOverview(tableRows, currency) : null;
    // Network-wide table: prefer overview KPIs so a poisoned detail cache cannot show $15k.
    if (!hasConcreteInventoryFilter && overviewData?.summary) {
      const s = overviewData.summary;
      return {
        total_line_item_level_all_revenue: Number(s.revenue ?? s.selectRange ?? 0) || 0,
        total_line_item_level_impressions: Number(s.impressions ?? 0) || 0,
        total_line_item_level_without_cpd_average_ecpm: Number(s.ecpm ?? 0) || 0,
        total_active_view_viewable_impressions_rate: s.viewability ?? 0,
      };
    }
    const s = detailData?.summary;
    // Prefer summing table rows for site filters so Total matches the breakdown.
    // Only fall back to API summary when the table was capped (incomplete).
    if (hasConcreteSite && fromRows && truncated !== true) {
      return {
        total_line_item_level_all_revenue: fromRows.revenue,
        total_line_item_level_impressions: fromRows.impressions,
        total_line_item_level_without_cpd_average_ecpm: fromRows.ecpm,
        total_active_view_viewable_impressions_rate: fromRows.viewability,
      };
    }
    if (!s) {
      if (!fromRows) return null;
      return {
        total_line_item_level_all_revenue: fromRows.revenue,
        total_line_item_level_impressions: fromRows.impressions,
        total_line_item_level_without_cpd_average_ecpm: fromRows.ecpm,
        total_active_view_viewable_impressions_rate: fromRows.viewability,
      };
    }
    const apiRev = Number(s.revenue ?? s.selectRange ?? 0) || 0;
    const apiImp = Number(s.impressions ?? 0) || 0;
    const apiEcpm = Number(s.ecpm ?? 0) || 0;
    // Guard against bad long-range coercion ($4.50 revenue / $0 eCPM with huge imps).
    if (
      fromRows
      && apiImp > 0
      && fromRows.revenue > 0
      && apiRev > 0
      && apiRev < fromRows.revenue * 0.01
      && (apiEcpm <= 0 || apiRev < 100)
    ) {
      return {
        total_line_item_level_all_revenue: fromRows.revenue,
        total_line_item_level_impressions: fromRows.impressions,
        total_line_item_level_without_cpd_average_ecpm: fromRows.ecpm,
        total_active_view_viewable_impressions_rate: fromRows.viewability,
      };
    }
    return {
      total_line_item_level_all_revenue: apiRev,
      total_line_item_level_impressions: apiImp,
      total_line_item_level_without_cpd_average_ecpm: apiEcpm,
      total_active_view_viewable_impressions_rate: s.viewability ?? 0,
    };
  }, [
    detailData?.summary,
    detailData?.pagination?.truncated,
    applied?.site,
    tableRows,
    currency,
    hasConcreteInventoryFilter,
    overviewData?.summary,
  ]);

  const overviewSummary = useMemo(() => {
    // Ignore detail payloads stamped for a different GAM network.
    const detailOk = !detailData?._clientId
      || !user?.clientId
      || String(detailData._clientId) === String(user.clientId);
    const fromDetail = detailOk ? mapDetailSummary(detailData?.summary) : null;
    const fromRows = (detailOk && tableRows.length)
      ? summarizeRowsForOverview(tableRows, currency)
      : null;
    let base = {};

    if (isScopedDashboardUser) {
      if (hasConcreteInventoryFilter) {
        // Show overview KPIs immediately; refine from detail once it has metrics.
        if (fromDetail && !detailLoading && summaryHasMetrics(detailData?.summary)) {
          base = fromDetail;
        } else if (summaryHasMetrics(overviewData?.summary)) {
          base = overviewData.summary;
        } else if (fromDetail) {
          base = fromDetail;
        } else if (fromRows) {
          base = fromRows;
        } else {
          base = overviewData?.summary || {};
        }
      } else {
        // Network-wide / Select-All: always trust overview API (tenant network_rollup).
        base = overviewData?.summary || {};
      }
    } else if (hasConcreteInventoryFilter && fromDetail && !detailLoading) {
      base = fromDetail;
    } else if (hasConcreteInventoryFilter && detailOk && detailData) {
      base = fromDetail || fromRows || {};
    } else {
      base = overviewData?.summary || {};
    }

    // Only reconcile mangled filtered summaries against table rows.
    // Never let stale/wrong detail rows overwrite a correct network overview (~$26 → $15k leak).
    if (hasConcreteInventoryFilter && fromRows) {
      const apiRev = Number(base.revenue ?? base.selectRange ?? 0) || 0;
      const apiEcpm = Number(base.ecpm ?? 0) || 0;
      if (
        fromRows.revenue > 0
        && apiRev > 0
        && apiRev < fromRows.revenue * 0.01
        && (apiEcpm <= 0 || apiRev < 100)
      ) {
        base = { ...base, ...fromRows };
      }
    }

    const priorSum = priorDetail?.summary || priorOverview?.summary || null;
    return withPeriodDeltas(base, priorSum);
  }, [
    isScopedDashboardUser,
    filterApplied,
    hasInventoryFilter,
    hasConcreteInventoryFilter,
    detailLoading,
    detailData,
    tableRows,
    currency,
    overviewData,
    mapDetailSummary,
    priorOverview,
    priorDetail,
    user?.clientId,
  ]);

  const overviewCardLoading = useMemo(() => {
    if (isScopedDashboardUser) {
      if (hasConcreteInventoryFilter) return detailLoading && !detailData;
      // Keep cards visible once we have a summary — background refresh must not skeleton.
      if (overviewData?.summary) return false;
      return overviewLoading;
    }
    if (hasConcreteInventoryFilter) return detailLoading && !detailData;
    if (overviewData?.summary) return false;
    return overviewLoading;
  }, [
    isScopedDashboardUser,
    filterApplied,
    hasInventoryFilter,
    hasConcreteInventoryFilter,
    detailLoading,
    detailData,
    overviewLoading,
    overviewData,
  ]);

  const enrichedRows = useMemo(() => {
    const rows = Array.isArray(detailData?.rows) ? detailData.rows : [];
    return enrichReportRows(rows, [
      'date',
      'domain',
      'site_name',
      'ad_unit_name',
      'mobile_app_name',
      'country_name',
      'device_category_name',
      'mobile_device_name',
      'programmatic_channel_name',
      'demand_channel_name',
    ], [
      'total_line_item_level_cpm_and_cpc_revenue',
      'total_line_item_level_impressions',
      'total_line_item_level_ctr',
      'total_line_item_level_clicks',
      'total_inventory_level_unfilled_impressions',
      'total_line_item_level_without_cpd_average_ecpm',
      'total_active_view_viewable_impressions_rate',
    ]);
  }, [detailData?.rows]);

  const dailySeries = useMemo(() => {
    const trend = detailData?.trend || [];
    // Prefer server trend (full-range SQL) — compact table rows are truncated.
    if (Array.isArray(trend) && trend.length) {
      const fromTrend = trend.map((item) => ({
        date: item.date,
        revenue: toNumber(item.earning ?? item.revenue),
        impressions: toNumber(item.impressions),
      })).filter((d) => d.date);
      if (fromTrend.some((d) => d.revenue > 0 || d.impressions > 0)) return fromTrend;
    }
    return buildDailySeries(enrichedRows, trend);
  }, [enrichedRows, detailData?.trend]);

  const engagementSeries = useMemo(() => {
    // Prefer full-range trend for daily impressions so truncated table rows don't hide early days.
    const trend = detailData?.trend || [];
    if (Array.isArray(trend) && trend.length) {
      const fromTrend = trend.map((item) => {
        const impressions = toNumber(item.impressions);
        const clicks = toNumber(item.clicks);
        return {
          date: item.date,
          impressions,
          clicks,
          unfilled: 0,
          ctr: impressions > 0 && clicks > 0 ? +((clicks / impressions) * 100).toFixed(2) : 0,
          fillRate: 0,
        };
      }).filter((d) => d.date);
      if (fromTrend.some((d) => d.impressions > 0)) return fromTrend;
    }
    return buildEngagementSeries(enrichedRows);
  }, [enrichedRows, detailData?.trend]);

  const shareSeries = useMemo(() => {
    const charts = detailData?.charts;
    if (charts?.revenue || charts?.device || charts?.country) {
      return {
        revenue: Array.isArray(charts.revenue) ? charts.revenue : [],
        device: Array.isArray(charts.device) ? charts.device : [],
        country: Array.isArray(charts.country) ? charts.country : [],
      };
    }
    return {
      revenue: buildRevenueDomainShare(
        enrichedRows,
        normalizeInventorySelections(
          { domain: applied?.domain || [] },
          {},
          scopedNormOpts
        ).domain || []
      ),
      device: buildShareSeries(enrichedRows, [
        'device_category_name', 'mobile_device_name', 'device', 'DEVICE_CATEGORY_NAME', 'device_name', 'deviceType',
      ], 'revenue', { deviceFriendly: true, topN: 6 }),
      country: buildShareSeries(enrichedRows, [
        'country_name', 'country', 'COUNTRY_NAME', 'countryName', 'countryCode',
      ], 'revenue', { topN: 10 }),
    };
  }, [enrichedRows, applied?.domain, detailData?.charts, scopedNormOpts]);

  const dailyWithEcpm = useMemo(() => withDailyEcpm(dailySeries), [dailySeries]);

  // Currency safeguard: ROI's earn figure assumes the warehouse revenue is in the currency
  // reported by /roi/summary (adsSpendCurrency / spendCurrency). If that ever disagrees with
  // the currency the GAM overview is displaying Revenue in, do not combine them into one KPI
  // row — show Spend/Profit/ROI as unavailable instead of a silently-wrong figure.
  const roiCurrency = roiSummary?.adsSpendCurrency || roiBreakdown?.spendCurrency || null;
  const roiCurrencyMismatch = Boolean(roiCurrency) && Boolean(currency)
    && String(roiCurrency).toUpperCase() !== String(currency).toUpperCase();
  const roiUnavailable = isMultiNetworkView || roiFetchFailed || roiCurrencyMismatch || !roiSummary;
  const roiUnavailableReason = isMultiNetworkView
    ? 'Not available when viewing multiple merged networks together.'
    : roiCurrencyMismatch
      ? `Revenue is shown in ${currency} but ROI data is in ${roiCurrency} — hidden to avoid a misleading combined figure.`
      : roiFetchFailed
        ? 'Could not load ROI data for this selection.'
        : 'Not available for this selection.';

  // Top Apps by Profit: aggregate the existing per-app, per-country breakdown rows into one
  // row per app (sum across countries). "Profit" here is earn − ad spend only — other/general
  // expenses aren't attributed to a single app in this data, so they're not subtracted here;
  // the Net Profit KPI (which does include them) is the whole-account figure.
  const roiAppRows = useMemo(() => {
    const rows = roiBreakdown?.countryTargetBreakdown;
    if (!Array.isArray(rows) || !rows.length) return [];
    const byApp = new Map();
    rows.forEach((r) => {
      if (!r || r.targetType !== 'app' || !r.targetKey) return;
      const cur = byApp.get(r.targetKey) || { targetKey: r.targetKey, adsSpend: 0, earn: 0 };
      cur.adsSpend += Number(r.adsSpend) || 0;
      cur.earn += Number(r.earn) || 0;
      byApp.set(r.targetKey, cur);
    });
    return [...byApp.values()].map((r) => ({ ...r, profit: r.earn - r.adsSpend }));
  }, [roiBreakdown]);

  // Revenue vs Ad Spend: real daily ad spend, aggregated from the existing
  // countryTargetDailyBreakdown rows — never a period total spread across days.
  const roiDailySpendByDate = useMemo(() => {
    const rows = roiBreakdown?.countryTargetDailyBreakdown;
    if (!Array.isArray(rows) || !rows.length) return null;
    const map = new Map();
    rows.forEach((r) => {
      if (!r?.date) return;
      const prev = map.get(r.date) || 0;
      map.set(r.date, prev + (Number(r.adsSpend) || 0) + (Number(r.otherExpenses) || 0));
    });
    return map;
  }, [roiBreakdown]);

  const revenueSpendSeries = useMemo(() => {
    if (!roiDailySpendByDate) return [];
    return dailySeries.map((d) => ({
      date: d.date,
      revenue: d.revenue,
      spend: roiDailySpendByDate.get(d.date) || 0,
    }));
  }, [dailySeries, roiDailySpendByDate]);

  const revenueSpendUnavailable = roiUnavailable || !roiDailySpendByDate;
  const revenueSpendLoading = roiLoading || roiBreakdownLoading;

  const priorDailySeries = useMemo(() => {
    const trend = priorDetail?.trend || [];
    if (!Array.isArray(trend) || !trend.length) return [];
    return trend.map((item) => ({
      date: item.date,
      revenue: toNumber(item.earning ?? item.revenue),
      impressions: toNumber(item.impressions),
    }));
  }, [priorDetail?.trend]);

  const dailyCompareSeries = useMemo(
    () => withDailyEcpm(overlayPriorDaily(dailySeries, priorDailySeries)),
    [dailySeries, priorDailySeries]
  );

  const siteShareSeries = useMemo(
    () => buildSiteRevenueShare(enrichedRows, 10),
    [enrichedRows]
  );
  const priorSiteShareSeries = useMemo(
    () => buildSiteRevenueShare(priorDetail?.rows || [], 10),
    [priorDetail?.rows]
  );

  const insightItems = useMemo(() => {
    const currentShare = siteShareSeries;
    const currentCountry = Array.isArray(detailData?.charts?.country)
      ? detailData.charts.country
      : [];
    const priorShare = priorSiteShareSeries;
    const priorCountry = Array.isArray(priorDetail?.charts?.country) ? priorDetail.charts.country : [];
    if (
      !priorShare.length
      && !currentShare.length
      && !priorCountry.length
      && !priorDetail?.summary
      && !priorOverview?.summary
    ) {
      return [];
    }
    return buildInsights({
      currentSummary: overviewSummary,
      priorSummary: priorDetail?.summary || priorOverview?.summary || null,
      currentShare,
      priorShare,
      currentCountry,
      priorCountry,
      comparePhrase: compareLabel,
    });
  }, [
    overviewSummary,
    priorOverview,
    priorDetail,
    detailData?.charts?.country,
    compareLabel,
    siteShareSeries,
    priorSiteShareSeries,
  ]);

  const [thresholdBanners, setThresholdBanners] = useState([]);
  const [roiThresholdBanners, setRoiThresholdBanners] = useState([]);
  const ecpmThresholdBanners = useMemo(
    () => evaluateEcpmDropThreshold(overviewSummary?.ecpmChange, compareLabel),
    [overviewSummary?.ecpmChange, compareLabel]
  );
  const [dismissedAlerts, setDismissedAlerts] = useState(() => new Set());

  useEffect(() => {
    const items = evaluateRevenueDropThreshold(
      overviewSummary?.revenueChange,
      compareLabel
    );
    setThresholdBanners(items);
  }, [overviewSummary?.revenueChange, compareLabel]);

  // Reuse the same ROI threshold check Roi.js already runs (roiSpendPercent/roiExpensePercent
  // below 0%) — not a separate implementation, just the existing function called a second time.
  useEffect(() => {
    if (!roiSummary || roiUnavailable) {
      setRoiThresholdBanners([]);
      return;
    }
    setRoiThresholdBanners(evaluateRoiThresholds(roiSummary));
  }, [roiSummary, roiUnavailable]);

  const visibleThresholdBanners = useMemo(
    () => [...thresholdBanners, ...ecpmThresholdBanners, ...roiThresholdBanners].filter((b) => !dismissedAlerts.has(b.id)),
    [thresholdBanners, ecpmThresholdBanners, roiThresholdBanners, dismissedAlerts]
  );

  const stickyKpis = useMemo(() => ([
    { key: 'imps', label: 'Imps', value: overviewSummary?.impressions, change: overviewSummary?.impressionsChange },
    { key: 'rev', label: 'Rev', value: overviewSummary?.revenue ?? overviewSummary?.selectRange, change: overviewSummary?.revenueChange, money: true },
    { key: 'ecpm', label: 'eCPM', value: overviewSummary?.ecpm, change: overviewSummary?.ecpmChange, money: true },
  ]), [overviewSummary]);

  const dailyDates = useMemo(
    () => dailySeries.map((d) => d.date).filter(Boolean),
    [dailySeries]
  );
  const dailyScrollable = Boolean(scrollableChartMinWidth(dailySeries.length, { isNarrow }));
  const dailyDateAxis = useMemo(
    () => dateAxisProps(dailySeries.length, {
      isNarrow,
      dates: dailyDates,
      scrollable: dailyScrollable,
    }),
    [dailySeries.length, isNarrow, dailyDates, dailyScrollable]
  );
  const dailyMoneyWidth = useMemo(
    () => yAxisWidthForValues(dailySeries.map((d) => d.revenue), 'money', { isNarrow }),
    [dailySeries, isNarrow]
  );
  const dailyImpWidth = useMemo(
    () => yAxisWidthForValues(dailySeries.map((d) => d.impressions), 'raw', { isNarrow }),
    [dailySeries, isNarrow]
  );
  const dailyEcpmWidth = useMemo(
    () => yAxisWidthForValues(
      (dailyWithEcpm || []).map((d) => d.ecpm),
      'money',
      { isNarrow }
    ),
    [dailyWithEcpm, isNarrow]
  );
  const engagementDates = useMemo(
    () => engagementSeries.map((d) => d.date).filter(Boolean),
    [engagementSeries]
  );
  const engagementScrollable = Boolean(scrollableChartMinWidth(engagementSeries.length, { isNarrow }));
  const engagementDateAxis = useMemo(
    () => dateAxisProps(engagementSeries.length, {
      isNarrow,
      dates: engagementDates,
      scrollable: engagementScrollable,
    }),
    [engagementSeries.length, isNarrow, engagementDates, engagementScrollable]
  );
  const engagementClicksWidth = useMemo(
    () => yAxisWidthForValues(engagementSeries.map((d) => d.clicks), 'raw', { isNarrow }),
    [engagementSeries, isNarrow]
  );
  const engagementPctWidth = useMemo(
    () => yAxisWidthForValues(
      engagementSeries.flatMap((d) => [d.ctr, d.fillRate]),
      'percent',
      { isNarrow }
    ),
    [engagementSeries, isNarrow]
  );
  const engagementMargins = useMemo(
    () => chartMargins({
      isNarrow,
      hasAngledX: Boolean(engagementDateAxis.angle),
      yWidth: Math.max(engagementClicksWidth, engagementPctWidth),
    }),
    [isNarrow, engagementDateAxis.angle, engagementClicksWidth, engagementPctWidth]
  );
  const dailyChartMargins = useMemo(
    () => chartMargins({
      isNarrow,
      hasAngledX: Boolean(dailyDateAxis.angle),
      yWidth: dailyMoneyWidth,
      rightWidth: dailyImpWidth,
    }),
    [isNarrow, dailyDateAxis.angle, dailyMoneyWidth, dailyImpWidth]
  );
  const dailyEcpmMargins = useMemo(
    () => chartMargins({
      isNarrow,
      hasAngledX: Boolean(dailyDateAxis.angle),
      yWidth: dailyMoneyWidth,
      rightWidth: dailyEcpmWidth,
    }),
    [isNarrow, dailyDateAxis.angle, dailyMoneyWidth, dailyEcpmWidth]
  );
  const catAxisW = categoryAxisWidth({ isNarrow });
  const catLabelMax = categoryLabelMaxChars({ isNarrow });
  const hBarMargins = useMemo(
    () => ({ top: 8, right: 16, left: isNarrow ? 4 : 8, bottom: 8 }),
    [isNarrow]
  );
  const yieldSeries = useMemo(() => {
    if (!dailyWithEcpm.length || !engagementSeries.length) return [];
    const ctrByDate = new Map(engagementSeries.map((d) => [d.date, toNumber(d.ctr)]));
    const merged = dailyWithEcpm.map((d) => ({
      date: d.date,
      ecpm: toNumber(d.ecpm),
      ctr: ctrByDate.get(d.date) || 0,
    }));
    return merged.some((d) => d.ecpm > 0 && d.ctr > 0) ? merged : [];
  }, [dailyWithEcpm, engagementSeries]);
  const impressionCountryShare = useMemo(
    () => buildShareSeries(enrichedRows, [
      'country_name', 'country', 'COUNTRY_NAME', 'countryName', 'countryCode',
    ], 'impressions', { topN: 10 }),
    [enrichedRows]
  );
  const yieldMargins = useMemo(
    () => chartMargins({
      isNarrow,
      hasAngledX: Boolean(dailyDateAxis.angle),
      yWidth: dailyEcpmWidth,
      rightWidth: engagementPctWidth,
    }),
    [isNarrow, dailyDateAxis.angle, dailyEcpmWidth, engagementPctWidth]
  );
  const showRevenueCharts = vis.revenue !== false;
  const showImpressionCharts = vis.impressions !== false;
  const showEcpmCharts = showRevenueCharts && showImpressionCharts;
  const activeTrend = (
    (trendMetric === 'ecpm' && !showEcpmCharts)
    || (trendMetric === 'revenue' && !showRevenueCharts)
    || (trendMetric === 'impressions' && !showImpressionCharts)
  ) ? 'all' : trendMetric;
  const dataStillBuilding = detailData?.status === 'building';

  const hasChartReportData = useMemo(() => {
    if (detailData?.summary && (
      (Number(detailData.summary.impressions) || 0) > 0
      || (Number(detailData.summary.revenue) || 0) > 0
    )) {
      return true;
    }
    if (hasChartData(dailySeries, ['revenue', 'impressions'])) return true;
    if (hasChartData(shareSeries.revenue) || hasChartData(shareSeries.device) || hasChartData(shareSeries.country)) {
      return true;
    }
    return enrichedRows.some((row) => {
      const impressions = toNumber(readValue(row, ['impression', 'impressions', 'total_line_item_level_impressions'], ['impressionsTotal']));
      const revenue = toNumber(readValue(row, ['revenue', 'total_line_item_level_cpm_and_cpc_revenue'], ['earnings']));
      return impressions > 0 || revenue > 0;
    });
  }, [enrichedRows, detailData?.summary, dailySeries, shareSeries]);

  const hasFilteredReportData = useMemo(() => {
    if (!hasInventoryFilter) return hasChartReportData;
    return hasChartReportData;
  }, [hasInventoryFilter, hasChartReportData]);

  const skippedFilterChips = useMemo(() => {
    if (detailData?.reportWarningSkipped?.length) return detailData.reportWarningSkipped;
    return [];
  }, [detailData?.reportWarningSkipped]);

  const unavailableFilterChips = useMemo(() => {
    if (skippedFilterChips.length) return skippedFilterChips;
    if (hasInventoryFilter && !detailLoading && !hasFilteredReportData && detailData) {
      const chips = [];
      if (applied?.domain?.length) chips.push('Domain name');
      if (applied?.site?.length) chips.push('Site');
      if (applied?.domainName?.length) chips.push('Ad Unit');
      if (applied?.domainId?.length) chips.push('App ID');
      return chips;
    }
    return [];
  }, [
    skippedFilterChips,
    hasInventoryFilter,
    detailLoading,
    hasFilteredReportData,
    detailData,
    applied,
  ]);

  const showPartialCompatWarning = Boolean(
    hasInventoryFilter
    && !detailLoading
    && hasFilteredReportData
    && skippedFilterChips.length > 0
  );

  const showNoReportCard = Boolean(
    hasInventoryFilter
    && !detailLoading
    && !hasFilteredReportData
    && detailData
    && detailData?.status !== 'building'
  );

  const clearIncompatibleFilters = () => {
    const names = new Set(unavailableFilterChips);
    const next = { ...applied };
    if (names.has('Domain name')) { setDomain([]); next.domain = []; }
    if (names.has('Site')) { setSite([]); next.site = []; }
    if (names.has('Ad Unit')) { setDomainName([]); next.domainName = []; }
    if (names.has('App ID')) { setDomainId([]); next.domainId = []; }
    setApplied(next);
    setFilterApplied(true);
    showToast({ message: 'Removed incompatible filters' });
  };

  const presetLabel = DATE_PRESETS.find(p => p.id === preset)?.label || 'Custom';
  const isMock = overviewData?.isMock || detailData?.isMock;

  const filterSummary = useMemo(() => {
    const parts = [];
    if (customDatesIncomplete) {
      parts.push('Custom range incomplete');
    } else if (startDate && endDate) {
      parts.push(startDate === endDate ? startDate : `${startDate} → ${endDate}`);
    } else {
      parts.push(presetLabel);
    }
    if (hasInventoryFilter) {
      const bits = [];
      if (applied?.domain?.length && !isAllSelection(applied.domain)) bits.push(`${applied.domain.length} domains`);
      if (applied?.site?.length && !isAllSelection(applied.site)) bits.push(`${applied.site.length} sites`);
      if (applied?.domainName?.length && !isAllSelection(applied.domainName)) bits.push(`${applied.domainName.length} ad units`);
      if (applied?.domainId?.length && !isAllSelection(applied.domainId)) bits.push(`${applied.domainId.length} apps`);
      parts.push(bits.length ? bits.join(', ') : 'Filtered inventory');
    } else {
      parts.push('All inventory');
    }
    return parts.join(' · ');
  }, [
    customDatesIncomplete, startDate, endDate, presetLabel, hasInventoryFilter, applied,
  ]);

  const handleCompareMode = (mode) => {
    setCompareMode(mode);
    if (mode === 'custom' && (!compareStart || !compareEnd)) {
      const prior = previousPeriodRange(applied?.startDate || startDate, applied?.endDate || endDate);
      if (prior) {
        setCompareStart(prior.startDate);
        setCompareEnd(prior.endDate);
      }
    }
  };

  return (
    <div className="dashboard-page">
      <PageHeader
        title="Dashboard"
        subtitle={mergeIds?.length
          ? `Combined view across ${mergeIds.length} networks — your assigned inventory only`
          : 'See how much your network earned and how it is trending. Pick dates, then press Apply Filter.'}
      >
        <DataFreshness
          coverage={overviewData?.coverage}
          networkInfo={networkInfo}
          status={overviewData?.status}
          className="dash-freshness"
        />
      </PageHeader>
      {dateRestriction && (
        <p className="form-note page-restriction-note">
          {dateFilterLocked
            ? `Data locked to: ${formatDateRestrictionLabel(dateRestriction)}`
            : `Allowed filter window: ${formatDateRestrictionLabel(dateRestriction)}`}
        </p>
      )}

      {error && (
        <div className="error-box dash-error-box" role="alert">
          <div className="dash-error-copy">
            <strong>Couldn’t load live metrics</strong>
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => { loadOverview(); if (canGenerate) loadDetail(); }} className="btn-retry">Retry</button>
        </div>
      )}

      {!(hasInventoryFilter && !detailLoading && !hasFilteredReportData) && (
        <>
          {visibleThresholdBanners.length > 0 && (
            <section className="dash-group dash-group--alerts" aria-label="Needs attention">
              <h3 className="dash-group-label">Needs attention</h3>
              <ThresholdAlertBanner
                items={visibleThresholdBanners}
                onDismiss={(id) => setDismissedAlerts((prev) => new Set([...prev, id]))}
              />
            </section>
          )}
          <section className="dash-group" aria-label="Overview">
            <h3 className="dash-group-label">Overview</h3>
          <div className="dash-overview-row">
            <DashboardFinanceKpis
              summary={overviewSummary}
              currency={currency}
              loading={overviewCardLoading}
              compareLabel={compareLabel}
              roiSummary={roiSummary}
              roiPrevSummary={roiPrevSummary}
              roiLoading={roiLoading}
              roiUnavailable={roiUnavailable}
              roiUnavailableReason={roiUnavailableReason}
            />
          </div>
          <div className="dash-overview-row">
            <DashboardPerformanceKpis
              summary={overviewSummary}
              currency={currency}
              loading={overviewCardLoading}
              compareLabel={compareLabel}
            />
          </div>
          {!overviewCardLoading && insightItems.length > 0 && (
            <InsightsStrip items={insightItems} compareLabel={compareLabel} />
          )}
          </section>
        </>
      )}

      {!canGenerate ? (
        <AccessRestricted title={NO_VIEW_REPORTS_TITLE} message={NO_VIEW_REPORTS_MSG} />
      ) : (
        <>
      {detailLoading && (
        <div className="dash-skeleton-grid" aria-busy="true" aria-label="Loading charts">
          <div className="chart-card wide dash-skeleton-card">
            <div className="skeleton dash-skeleton-title" />
            <div className="skeleton dash-skeleton-chart" />
          </div>
          <div className="charts-grid">
            <div className="chart-card dash-skeleton-card">
              <div className="skeleton dash-skeleton-title" />
              <div className="skeleton dash-skeleton-chart sm" />
            </div>
            <div className="chart-card dash-skeleton-card">
              <div className="skeleton dash-skeleton-title" />
              <div className="skeleton dash-skeleton-chart sm" />
            </div>
          </div>
        </div>
      )}

      {detailLoading && slowDetail && (
        <div className="gam-report-warning" role="status">
          <span className="gam-report-warning-icon" aria-hidden>…</span>
          Reports are taking longer than usual to respond. Please wait…
        </div>
      )}

      {!detailLoading && dataStillBuilding && (
        <div className="chart-annotation" role="status">
          {hasChartReportData
            ? 'Data is still filling in for this range. Totals may change when the sync finishes.'
            : 'Fetching live metrics for this account. This can take a minute on first login…'}
        </div>
      )}

      {showPartialCompatWarning && (
        <div className="warn-card warn-card-partial" role="status" style={{ marginTop: 16 }}>
          <div className="warn-card-main">
            <div className="warn-card-left">
              <div className="warn-card-icon-wrap">
                <span aria-hidden>i</span>
              </div>
              <div className="warn-card-body">
                <div className="warn-card-title">Showing compatible data</div>
                <div className="warn-card-desc">
                  Some selected filters can&apos;t be combined in one result set.
                  Results below use the compatible subset. Remove the unavailable items for a complete selection.
                </div>
                {canFilter && skippedFilterChips.length > 0 && (
                  <div className="warn-card-btns">
                    <button type="button" className="warn-btn-primary" onClick={clearIncompatibleFilters}>
                      Remove these and apply
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div className="warn-card-right">
              <div className="warn-card-section-label">Skipped (incompatible)</div>
              <div className="warn-chip-row">
                {skippedFilterChips.map((name) => (
                  <span key={name} className="warn-chip warn-chip-unavail">{name}</span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {showNoReportCard && (
        <div className="warn-card" role="status" style={{ marginTop: 16 }}>
          <div className="warn-card-main">
            <div className="warn-card-left">
              <div className="warn-card-icon-wrap">
                <span aria-hidden>i</span>
              </div>
              <div className="warn-card-body">
                <div className="warn-card-title">No report data found</div>
                <div className="warn-card-desc">
                  The highlighted filters on the right could not return any data for your selected combination and date range.
                  These filters are not supported together — remove them or adjust your selection to view complete data.
                </div>
                <div className="warn-card-btns">
                  {canFilter && (
                    <>
                      <button type="button" className="warn-btn-primary" onClick={clearIncompatibleFilters}>
                        Remove these and apply
                      </button>
                      <button type="button" className="warn-btn-secondary" onClick={reset}>↺ Clear all filters</button>
                    </>
                  )}
                </div>
              </div>
            </div>
            <div className="warn-card-right">
              <div className="warn-card-section-label">Unavailable filters for current selection</div>
              <div className="warn-chip-row">
                {unavailableFilterChips.map((name) => (
                  <span key={name} className="warn-chip warn-chip-unavail">{name}</span>
                ))}
              </div>
            </div>
          </div>
          <div className="warn-card-hint-bar">
            <span className="warn-card-hint-icon" aria-hidden>i</span>
            <span>Some selected filters can&apos;t be combined in the same report. Remove incompatible filters to view complete data.</span>
          </div>
        </div>
      )}


      {!detailLoading && hasChartReportData && (
        <section className="dash-group" aria-label="Trend">
          <h3 className="dash-group-label">Trend</h3>
          <RevenueVsSpendChart
            data={revenueSpendSeries}
            currency={currency}
            isNarrow={isNarrow}
            loading={revenueSpendLoading && !revenueSpendSeries.length}
            unavailable={revenueSpendUnavailable}
            unavailableReason={roiUnavailable ? roiUnavailableReason : 'Daily ad spend data is not available for this selection.'}
          />
        </section>
      )}

      {!detailLoading && !hasChartReportData && detailData && (
        <div className="dash-empty-state" role="status">
          <div className="dash-empty-icon" aria-hidden>
            <EmptyIcon size={40} />
          </div>
          <h3 className="dash-empty-title">No data for this range</h3>
          <p className="dash-empty-desc">
            Nothing matched this range. Try yesterday, last 7 days, or reset filters.
          </p>
          <div className="dash-empty-actions">
            {canFilter && (
              <button type="button" className="btn-generate" onClick={() => applyPreset('yesterday')}>Try yesterday</button>
            )}
            {canFilter && (
              <button type="button" className="btn-reset" onClick={() => applyPreset('last7')}>Try last 7 days</button>
            )}
            {canFilter && (
              <button type="button" className="btn-reset" title="Clear every filter and return to the default dates" onClick={reset}>Clear all filters</button>
            )}
          </div>
        </div>
      )}

      {!detailLoading && canGenerate && (hasChartReportData || roiAppRows.length > 0) && (
        <section className="dash-group" aria-label="Top performers">
        <h3 className="dash-group-label">Top performers</h3>
        <div className="dash-top-performers">
          <TopDomainsByRevenue
            rows={shareSeries.revenue}
            currency={currency}
            loading={detailLoading}
            limit={5}
          />
          <TopDomainsByRevenue
            rows={shareSeries.country}
            currency={currency}
            loading={detailLoading}
            limit={5}
            title="Top Countries by Revenue"
            hint="Where your revenue comes from"
            emptyText="No country revenue recorded for this range."
          />
          <TopAppsByProfit
            rows={roiAppRows}
            currency={roiCurrency || currency}
            loading={roiBreakdownLoading && !roiAppRows.length}
            unavailable={roiUnavailable}
            unavailableReason={roiUnavailableReason}
            limit={5}
          />
        </div>
        </section>
      )}
        </>
      )}
    </div>
  );
}

/** Dashboard with a timezone picker (admins and domain users); each zone remounts the view so no numbers carry over. */
export default function Dashboard() {
  const { tz, options, change } = useReportTimezone();
  return (
    <>
      {options.options.length > 1 && (
        <TimezoneSwitcher
          networkTz={options.networkTz}
          options={options.options}
          value={tz}
          hourlyFrom={options.hourlyFrom}
          stale={Boolean(options.stale)}
          onChange={change}
        />
      )}
      <DashboardView key={tz || (options.networkTz && options.networkTz !== APP_TIMEZONE ? options.networkTz : 'network')} />
    </>
  );
}
