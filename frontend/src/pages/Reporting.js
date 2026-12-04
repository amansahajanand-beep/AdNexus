import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { reportsAPI } from '../utils/api';
import './Reporting.css';
import { mergeDashboardResponses } from '../utils/report/mergeNetworkReports';
import { APP_TIMEZONE, nowTimeInTZ, todayInTZ } from '../utils/datetime';
import TimezoneSwitcher from '../components/ui/TimezoneSwitcher';
import useReportTimezone from '../hooks/useReportTimezone';
import {
  getDateRestriction,
  clampDateRange,
  clampPresetRange,
  clampDateValue,
  initialReportDatesForUser,
  defaultReportRangeForUser,
  formatDateRestrictionLabel,
  isPresetAllowedForRestriction,
  isFixedDateRestriction,
  isCustomRangeIncomplete,
  allowedDatePresets,
} from '../utils/dateRestriction';
import AccessRestricted from '../components/ui/AccessRestricted';
import PageHeader from '../components/ui/PageHeader';
import MultiSelect from '../components/ui/MultiSelect';
import FilterChips from '../components/ui/FilterChips';
import FilterHint from '../components/ui/FilterHint';
import ReportBuilderFilters from '../components/ui/ReportBuilderFilters';
import { FilterFieldIcon, Settings as SettingsIcon } from '../components/ui/Icon';
import {
  dimensionsToChips,
  metricsToChips,
  reportSettingsToChips,
  dimensionLabel,
  metricLabel,
  DEFAULT_REPORT_DIMENSIONS,
  DEFAULT_REPORT_METRICS,
  DEFAULT_REPORT_SETTINGS,
  REPORT_SETTINGS_OPTIONS,
  DATE_PRESETS,
} from '../utils/report/gamReportCatalog';
import { buildFilterDropdownOptions } from '../utils/catalogOptions';
import { normalizeInventorySelections, slimFiltersForPersist, isAllSelection, ALL_SENTINEL } from '../utils/inventorySelection';
import { buildAppliedFilterChips, removeFilterChip } from '../utils/filterChips';
import { saveReportPage } from '../store/slices/reportSlice';
import { isReportCacheFresh } from '../hooks/useReportPageCache';
import { useMedia } from '../hooks/useMedia';
import DynamicReportTable from '../components/ui/DynamicReportTable';
import ReportAutoCharts from '../components/ui/ReportAutoCharts';
import GamReportControlBar from '../components/ui/GamReportControlBar';
import {
  resolveReportTableConfig,
  buildReportColumns,
  hasActiveReport,
  aggregateRowsByColumns,
  summarizeReportingRows,
} from '../utils/dynamicReportTable';
import { enrichReportRows, sortRowsByCompleteness } from '../utils/enrichReportRows';
import { resolveReportingQuery } from '../utils/reportSelection';
import { rowMatchesChartDimension } from '../utils/reportChartSuggest';
import { useReportHotkeys } from '../hooks/useReportHotkeys';
import { showToast } from '../hooks/useToast';
import { encodeReportShare, parseReportShare, copyReportLink } from '../utils/reportShare';
import { usePermissions } from '../hooks/usePermissions';
import { NO_VIEW_REPORTS_MSG, NO_VIEW_REPORTS_TITLE, getAssignedInventoryScope, hasAssignedInventory, isAdmin } from '../utils/permissions';
import {
  EMPTY_INVENTORY_FILTERS,
  draftHasInventorySelection,
  getAssignedFilterVisibility,
  initialInventoryDraft,
  shouldAutoLoadScopedInventory,
  buildAssignedInventoryFilters,
} from '../utils/assignedInventoryFilters';
import { getUserFacingMessage, logErrorForDebug } from '../utils/userFacingError';
import NoDomainsAssignedNote from '../components/ui/NoDomainsAssignedNote';
import { getRecentFilters, saveRecentFilter, applyRecentFilter, clearRecentFilters, RECENT_FILTERS_CLEARED_EVENT } from '../utils/recentFilters';
import SavedFiltersBar from '../components/ui/SavedFiltersBar';
import SavePresetButton from '../components/ui/SavePresetButton';
import { SAVED_FILTERS_PAGES, getSavedFilters } from '../utils/savedFilters';
import { PRESET_PAGES, filtersOnlySnapshot } from '../utils/reportPresets';
import { getLastPageFilters, saveLastPageFilters, clearLastPageFilters, LAST_FILTER_PAGES } from '../utils/lastPageFilters';
import { downloadCsv, downloadExcel, exportCellValue } from '../utils/tableExport';
import { SkeletonBlock } from '../components/ui/Skeleton';
import CountUp from '../components/ui/CountUp';

const PAGE_SIZE = 50;
const POLL_MS = 30 * 60 * 1000; // matches backend 30-min cache TTL
const BUILDING_POLL_MAX_TRIES = 36; // 36 × 5s ≈ 3 min before we call it empty

function reportingAppliedKey(applied = {}) {
  const list = (v) => (Array.isArray(v) ? v : (v != null && v !== '' ? [v] : []))
    .map((x) => String(x).trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',');
  const dims = (applied.reportDimensions || []).map(String).sort().join(',');
  const mets = (applied.reportMetrics || []).map(String).sort().join(',');
  return [
    String(applied.startDate || '').slice(0, 10),
    String(applied.endDate || '').slice(0, 10),
    list(applied.domain),
    list(applied.site),
    list(applied.domainName),
    list(applied.domainId),
    list(applied.country),
    dims,
    mets,
  ].join('|');
}

function reportPayloadHasRows(payload) {
  if (!payload) return false;
  if (Array.isArray(payload.rows) && payload.rows.length > 0) return true;
  const s = payload.summary || {};
  return (Number(s.totalRevenue) || 0) > 0
    || (Number(s.offeredRecords) || 0) > 0
    || (Number(s.impressions) || 0) > 0
    || (Number(s.revenue) || 0) > 0;
}

const MET_REVENUE = 'total_line_item_level_cpm_and_cpc_revenue';
const MET_IMPRESSIONS = 'total_line_item_level_impressions';
const MET_CTR = 'total_line_item_level_ctr';
const MET_CLICKS = 'total_line_item_level_clicks';
const MET_FILL = 'total_fill_rate';

/** One-click report presets (dims/metrics + optional date preset). */
const QUICK_VIEWS = [
  { id: 'today', label: 'Today', preset: 'today' },
  {
    id: 'rev-domain',
    label: 'Revenue by domain',
    preset: 'last7',
    dims: ['date', 'domain'],
    mets: [MET_REVENUE, MET_IMPRESSIONS],
  },
  {
    id: 'fill',
    label: 'Fill rate',
    preset: 'last7',
    dims: ['date'],
    mets: [MET_FILL, MET_IMPRESSIONS],
  },
  {
    id: 'ctr',
    label: 'CTR trend',
    preset: 'last7',
    dims: ['date'],
    mets: [MET_CTR, MET_CLICKS, MET_IMPRESSIONS],
  },
];

function normalizeCountry(v) {
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v.filter(Boolean) : [v];
}

// Parent domain from an ad-unit name, e.g. "arenahubply.com_inter (233...)"
// → "arenahubply.com". Keep this in sync with the backend (reports.js).

function money(v, currency = 'USD') {
  const sym = currency === 'INR' ? '\u20B9' : '$';
  const num = parseFloat(v || 0);
  return `${sym}${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function num(v) {
  return parseInt(v || 0).toLocaleString();
}

function ReportingView() {
  const dispatch = useDispatch();
  const { has, visibility: clientVis, user } = usePermissions();
  const canGenerate = has('canGenerateReports');
  const inventoryScope = getAssignedInventoryScope(user);
  const inventoryAssigned = hasAssignedInventory(user);
  const filterVisibility = getAssignedFilterVisibility(user);
  const outlet = useOutletContext() || {};
  const { networkInfo } = outlet;
  const accountNetworks = Array.isArray(outlet.accountNetworks) ? outlet.accountNetworks : [];
  const mergeIds = useMemo(() => {
    if (isAdmin(user)) return null;
    const ids = (Array.isArray(outlet.mergeNetworkIds) && outlet.mergeNetworkIds.length
      ? outlet.mergeNetworkIds
      : accountNetworks.map((n) => n.id)
    ).map((id) => String(id || '').trim()).filter(Boolean);
    return ids.length > 1 ? [...new Set(ids)] : null;
  }, [user, outlet.mergeNetworkIds, accountNetworks]);
  const mergeCacheKey = mergeIds ? `merge:${[...mergeIds].sort().join(',')}` : null;
  // Admin: sidebar network. Domain multi-network: merge key. Else primary client.
  const reportClientId = mergeCacheKey
    || outlet.viewClientId
    || user?.clientId
    || null;
  const reportCacheRef = useRef(new Map());

  const scopedNormOpts = useMemo(() => ({
    expandAll: !!filterVisibility.isScopedUser,
    assignedScope: inventoryScope,
  }), [filterVisibility.isScopedUser, inventoryScope]);
  const savedRaw = useSelector((s) => s.reports?.reporting);
  const saved = (
    (!savedRaw?.userId || savedRaw.userId === user?.id)
    && user?.clientId
    && savedRaw?.clientId
    && String(savedRaw.clientId) === String(user.clientId)
  ) ? savedRaw : null;
  const [searchParams, setSearchParams] = useSearchParams();
  const shareHydratedRef = useRef(false);
  const undoSnapRef = useRef(null);
  const dateRestriction = useMemo(() => getDateRestriction(user), [user]);
  const dateFilterLocked = Boolean(isFixedDateRestriction(dateRestriction));
  const todayInit = useMemo(() => defaultReportRangeForUser(user), [user]);
  const initDates = useMemo(() => initialReportDatesForUser(user, saved), [user, saved]);
  const buildDefaultApplied = () => ({
    ...todayInit,
    country: [],
    ...EMPTY_INVENTORY_FILTERS,
    reportDimensions: [...DEFAULT_REPORT_DIMENSIONS],
    // Total revenue (+ impressions) by default so cards load without Apply.
    reportMetrics: [...DEFAULT_REPORT_METRICS],
    reportSettings: DEFAULT_REPORT_SETTINGS,
  });
  const buildScopedApplied = (dates = todayInit) => ({
    ...buildDefaultApplied(),
    ...dates,
    ...buildAssignedInventoryFilters(user),
  });
  const cacheFresh = isReportCacheFresh(saved, POLL_MS, { clientId: user?.clientId })
    && Boolean(resolveReportingQuery(saved?.applied));

  const savedInv = saved ? {
    domain: saved.domain, site: saved.site, domainName: saved.domainName, domainId: saved.domainId,
  } : {};
  const invDraft = initialInventoryDraft(user, savedInv);
  const scopedAutoLoad = shouldAutoLoadScopedInventory(user);

  const [preset, setPreset] = useState(() => saved?.preset ?? 'today');
  const [startDate, setStartDate] = useState(() => initDates.startDate);
  const [endDate, setEndDate] = useState(() => initDates.endDate);
  const [country, setCountry] = useState(() => normalizeCountry(saved?.country));
  const [domainName, setDomainName] = useState(() => (
    filterVisibility.isScopedUser ? invDraft.domainName : (saved?.domainName ?? invDraft.domainName)
  ));
  const [domainId, setDomainId] = useState(() => (
    filterVisibility.isScopedUser ? invDraft.domainId : (saved?.domainId ?? invDraft.domainId)
  ));
  const [domain, setDomain] = useState(() => (
    filterVisibility.isScopedUser ? invDraft.domain : (saved?.domain ?? invDraft.domain)
  ));
  const [site, setSite] = useState(() => (
    filterVisibility.isScopedUser ? invDraft.site : (saved?.site ?? invDraft.site)
  ));
  const [catalog, setCatalog] = useState([]);
  const [catalogLists, setCatalogLists] = useState({ domainRoots: [], siteHosts: [], sitesByDomain: {}, adUnitsByHost: {}, appIds: [] });
  const [noDomainsAssigned, setNoDomainsAssigned] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [countryOptions, setCountryOptions] = useState([]);
  const [countryLoading, setCountryLoading] = useState(true);
  const countryMultiOptions = useMemo(
    () => countryOptions.map((c) => ({ value: String(c.id), label: c.name })),
    [countryOptions]
  );

  const [filtersOpen, setFiltersOpen] = useState(() => saved?.filtersOpen ?? !filterVisibility.isScopedUser);
  const [breakdownOpen, setBreakdownOpen] = useState(() => saved?.breakdownOpen ?? true);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  // Restore saved builder state; default metrics = Total revenue (+ impressions).
  const [reportDimensions, setReportDimensions] = useState(() => (
    saved?.reportDimensions?.length ? saved.reportDimensions : [...DEFAULT_REPORT_DIMENSIONS]
  ));
  const [reportMetrics, setReportMetrics] = useState(
    () => (saved?.reportMetrics?.length ? saved.reportMetrics : [...DEFAULT_REPORT_METRICS])
  );
  const [reportSettings, setReportSettings] = useState(
    () => saved?.reportSettings ?? DEFAULT_REPORT_SETTINGS
  );
  const filterPanelRef = useRef(null);

  const [applied, setApplied] = useState(() => {
    const withCountry = (obj) => ({ ...obj, country: normalizeCountry(obj?.country) });
    const ensureDefaults = (obj) => {
      const o = withCountry(obj);
      const next = { ...o };
      if (!next.reportMetrics?.length) next.reportMetrics = [...DEFAULT_REPORT_METRICS];
      if (!next.reportDimensions?.length) next.reportDimensions = [...DEFAULT_REPORT_DIMENSIONS];
      if (!next.reportSettings || typeof next.reportSettings !== 'object') {
        next.reportSettings = { ...DEFAULT_REPORT_SETTINGS };
      } else if (!next.reportSettings.runType) {
        next.reportSettings = { ...DEFAULT_REPORT_SETTINGS, ...next.reportSettings };
      }
      return next;
    };
    // Domain user: never restore auto-applied full inventory — dates + default metrics only.
    if (filterVisibility.isScopedUser) {
      return ensureDefaults({
        ...buildDefaultApplied(),
        startDate: saved?.applied?.startDate || saved?.startDate || todayInit.startDate,
        endDate: saved?.applied?.endDate || saved?.endDate || todayInit.endDate,
        ...EMPTY_INVENTORY_FILTERS,
      });
    }
    if (saved?.applied) return ensureDefaults(saved.applied);
    if (scopedAutoLoad) return ensureDefaults(buildScopedApplied());
    return ensureDefaults(buildDefaultApplied());
  });
  const [data, setData] = useState(() => (cacheFresh ? saved?.data : null) ?? null);
  // Nothing loads or shows until the user clicks Apply Filter. The only
  // exception is a fresh cache from a previous session, which we restore.
  const [hasApplied, setHasApplied] = useState(
    () => Boolean(cacheFresh && (saved?.data || saved?.progData))
  );
  const [loading, setLoading] = useState(false);
  const [slowLoad, setSlowLoad] = useState(false);
  const [recentFilters, setRecentFilters] = useState(() => getRecentFilters(user?.id));
  const slowTimerRef = useRef(null);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(() => saved?.page ?? 1);
  const [search, setSearch] = useState(() => saved?.search ?? '');
  const [segmentFilter, setSegmentFilter] = useState(null);
  const [activeQuickView, setActiveQuickView] = useState(null);
  const [tableDensity, setTableDensity] = useState(() => {
    try {
      return localStorage.getItem('adnexus.tableDensity:reporting') === 'compact' ? 'compact' : 'comfortable';
    } catch {
      return 'comfortable';
    }
  });
  const [lastUpdated, setLastUpdated] = useState(() => saved?.lastUpdated ?? null);
  const [fetchedAt, setFetchedAt] = useState(() => saved?.fetchedAt ?? null);
  const [progData, setProgData] = useState(() => (cacheFresh ? saved?.progData : null) ?? null);
  const pollRef = useRef(null);
  const skipInitialLoadRef = useRef(cacheFresh);
  const loadGenRef = useRef(0);
  const buildingPollRef = useRef(0);
  const loadInFlightRef = useRef(false);
  const loadKeyRef = useRef('');
  const dataRef = useRef(null);
  const progDataRef = useRef(null);
  // Set when the background report never finished — stops the endless hourglass.
  const [buildingTimedOut, setBuildingTimedOut] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(
    () => Boolean(domainName?.length || domainId?.length)
  );
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const datePickerRef = useRef(null);
  const [formatOpen, setFormatOpen] = useState(false);
  const settingsDropdownRef = useRef(null);

  useEffect(() => {
    setRecentFilters(getRecentFilters(user?.id));
  }, [user?.id]);

  // Auto-reveal "More filters" once Ad Unit / App already hold a selection
  // (saved filter, recent filter, or shared link) so it's never hidden-but-active.
  useEffect(() => {
    if (domainName?.length || domainId?.length) setMoreFiltersOpen(true);
  }, [domainName, domainId]);

  useEffect(() => {
    try {
      localStorage.setItem('adnexus.tableDensity:reporting', tableDensity);
    } catch {
      /* ignore */
    }
  }, [tableDensity]);

  useEffect(() => {
    const onCleared = () => setRecentFilters([]);
    window.addEventListener(RECENT_FILTERS_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(RECENT_FILTERS_CLEARED_EVENT, onCleared);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (datePickerRef.current && !datePickerRef.current.contains(e.target)) {
        setDatePickerOpen(false);
      }
      if (settingsDropdownRef.current && !settingsDropdownRef.current.contains(e.target)) {
        setFormatOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (shareHydratedRef.current) return;
    shareHydratedRef.current = true;
    const viewId = searchParams.get('view');
    if (viewId) {
      const found = getSavedFilters(SAVED_FILTERS_PAGES.reporting, user?.id).find((f) => f.id === viewId);
      if (found?.snapshot) {
        const snap = found.snapshot;
        if (snap.domain) setDomain(snap.domain);
        if (snap.site) setSite(snap.site);
        if (snap.domainName) setDomainName(snap.domainName);
        if (snap.domainId) setDomainId(snap.domainId);
        if (snap.country) setCountry(snap.country);
        if (snap.reportDimensions) setReportDimensions(snap.reportDimensions);
        if (snap.reportMetrics) setReportMetrics(snap.reportMetrics);
        if (snap.reportSettings) setReportSettings(snap.reportSettings);
      }
    }
    const shared = parseReportShare(searchParams);
    if (shared) {
      if (shared.preset && shared.preset !== 'custom') {
        const r = clampPresetRange(shared.preset, dateRestriction);
        setPreset(shared.preset);
        setStartDate(r.startDate);
        setEndDate(r.endDate);
        if (shared.reportDimensions?.length) setReportDimensions(shared.reportDimensions);
        if (shared.reportMetrics?.length) setReportMetrics(shared.reportMetrics);
        if (shared.domain?.length) setDomain(shared.domain);
        if (shared.site?.length) setSite(shared.site);
        if (shared.domainName?.length) setDomainName(shared.domainName);
        if (shared.domainId?.length) setDomainId(shared.domainId);
        if (shared.country?.length) setCountry(shared.country);
        setHasApplied(true);
        setApplied((prev) => ({
          ...prev,
          ...r,
          domain: shared.domain?.length ? shared.domain : prev.domain,
          site: shared.site?.length ? shared.site : prev.site,
          domainName: shared.domainName?.length ? shared.domainName : prev.domainName,
          domainId: shared.domainId?.length ? shared.domainId : prev.domainId,
          country: shared.country?.length ? shared.country : prev.country,
          reportDimensions: shared.reportDimensions?.length ? shared.reportDimensions : prev.reportDimensions,
          reportMetrics: shared.reportMetrics?.length ? shared.reportMetrics : prev.reportMetrics,
        }));
        return;
      }
      if (shared.startDate && shared.endDate) {
        const r = clampDateRange(shared.startDate, shared.endDate, dateRestriction);
        setPreset(shared.preset || 'custom');
        setStartDate(r.startDate);
        setEndDate(r.endDate);
        if (shared.reportDimensions?.length) setReportDimensions(shared.reportDimensions);
        if (shared.reportMetrics?.length) setReportMetrics(shared.reportMetrics);
        if (shared.domain?.length) setDomain(shared.domain);
        if (shared.site?.length) setSite(shared.site);
        if (shared.domainName?.length) setDomainName(shared.domainName);
        if (shared.domainId?.length) setDomainId(shared.domainId);
        if (shared.country?.length) setCountry(shared.country);
        setHasApplied(true);
        setApplied((prev) => ({
          ...prev,
          ...r,
          domain: shared.domain?.length ? shared.domain : prev.domain,
          site: shared.site?.length ? shared.site : prev.site,
          domainName: shared.domainName?.length ? shared.domainName : prev.domainName,
          domainId: shared.domainId?.length ? shared.domainId : prev.domainId,
          country: shared.country?.length ? shared.country : prev.country,
          reportDimensions: shared.reportDimensions?.length ? shared.reportDimensions : prev.reportDimensions,
          reportMetrics: shared.reportMetrics?.length ? shared.reportMetrics : prev.reportMetrics,
        }));
      }
      return;
    }
    if (viewId) return;
    const last = getLastPageFilters(LAST_FILTER_PAGES.reporting, user?.id);
    if (!last?.startDate || !last?.endDate) return;
    const r = clampDateRange(last.startDate, last.endDate, dateRestriction);
    setPreset(last.preset || 'custom');
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    if (last.domain?.length) setDomain(last.domain);
    if (last.site?.length) setSite(last.site);
    if (last.domainName?.length) setDomainName(last.domainName);
    if (last.domainId?.length) setDomainId(last.domainId);
    if (last.country?.length) setCountry(last.country);
    if (last.reportDimensions?.length) setReportDimensions(last.reportDimensions);
    if (last.reportMetrics?.length) setReportMetrics(last.reportMetrics);
    if (last.reportSettings && Object.keys(last.reportSettings).length) {
      setReportSettings(last.reportSettings);
    }
    const nextApplied = {
      ...r,
      domain: last.domain?.length ? last.domain : [],
      site: last.site?.length ? last.site : [],
      domainName: last.domainName?.length ? last.domainName : [],
      domainId: last.domainId?.length ? last.domainId : [],
      country: last.country?.length ? last.country : [],
      reportDimensions: last.reportDimensions?.length
        ? last.reportDimensions
        : [...DEFAULT_REPORT_DIMENSIONS],
      reportMetrics: last.reportMetrics?.length
        ? last.reportMetrics
        : [...DEFAULT_REPORT_METRICS],
      reportSettings: last.reportSettings && Object.keys(last.reportSettings).length
        ? last.reportSettings
        : DEFAULT_REPORT_SETTINGS,
    };
    setApplied((prev) => ({ ...prev, ...nextApplied }));
    setHasApplied(true);
    skipInitialLoadRef.current = false;
  }, [searchParams, user?.id, dateRestriction]);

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

  const currency = data?.summary?.currency || networkInfo?.currencyCode || 'USD';
  const isNarrow = useMedia('(max-width: 768px)');

  const persistRecentFilter = useCallback(() => {
    const snapshot = {
      preset,
      startDate,
      endDate,
      country,
      domain,
      site,
      domainName,
      domainId,
      reportDimensions,
      reportMetrics,
      reportSettings,
    };
    setRecentFilters(saveRecentFilter(slimFiltersForPersist(snapshot), user?.id));
  }, [preset, startDate, endDate, country, domain, site, domainName, domainId, reportDimensions, reportMetrics, reportSettings, user?.id]);

  const getSavedFilterSnapshot = useCallback(() => slimFiltersForPersist({
    country,
    domain,
    site,
    domainName,
    domainId,
    reportDimensions,
    reportMetrics,
    reportSettings,
  }), [country, domain, site, domainName, domainId, reportDimensions, reportMetrics, reportSettings]);

  const getPresetSnapshot = useCallback(() => filtersOnlySnapshot({
    country: applied?.country || country,
    domain: applied?.domain || domain,
    site: applied?.site || site,
    domainName: applied?.domainName || domainName,
    domainId: applied?.domainId || domainId,
    reportDimensions: applied?.reportDimensions || reportDimensions,
    reportMetrics: applied?.reportMetrics || reportMetrics,
  }), [
    applied, country, domain, site, domainName, domainId, reportDimensions, reportMetrics,
  ]);

  const handleApplySavedFilter = useCallback((snapshot) => {
    const nextCountry = normalizeCountry(snapshot.country);
    const nextDomain = snapshot.domain || [];
    const nextSite = snapshot.site || [];
    const nextDomainName = snapshot.domainName || [];
    const nextDomainId = snapshot.domainId || [];
    const nextDims = snapshot.reportDimensions?.length
      ? snapshot.reportDimensions
      : DEFAULT_REPORT_DIMENSIONS;
    const nextMets = snapshot.reportMetrics?.length
      ? snapshot.reportMetrics
      : DEFAULT_REPORT_METRICS;
    const nextSettings = snapshot.reportSettings && Object.keys(snapshot.reportSettings).length
      ? snapshot.reportSettings
      : DEFAULT_REPORT_SETTINGS;

    setCountry(nextCountry);
    setDomain(nextDomain);
    setSite(nextSite);
    setDomainName(nextDomainName);
    setDomainId(nextDomainId);
    setReportDimensions(nextDims);
    setReportMetrics(nextMets);
    setReportSettings(nextSettings);
    setPage(1);
    setChipsExpanded(false);
    setFiltersOpen(true);
    setData(null);
    setProgData(null);
    // Keep the user's current date range — saved filters never restore dates.
    setApplied({
      startDate,
      endDate,
      country: nextCountry,
      domain: nextDomain,
      site: nextSite,
      domainName: nextDomainName,
      domainId: nextDomainId,
      reportDimensions: nextDims,
      reportMetrics: nextMets,
      reportSettings: nextSettings,
    });
    setHasApplied(true);
  }, [startDate, endDate]);

  const load = useCallback(async (silent = false) => {
    if (!canGenerate) return;
    if (!reportClientId) return;
    const query = resolveReportingQuery(applied);
    if (!query) return;
    const { dims, mets } = query;
    const key = `${reportingAppliedKey(applied)}|${reportClientId || ''}`;
    // Coalesce identical in-flight loads (Strict Mode / applied object churn).
    if (loadInFlightRef.current && loadKeyRef.current === key) return;
    if (silent && loadInFlightRef.current) return;

    const loadGen = ++loadGenRef.current;
    // Cancel any in-flight building poll from a prior load.
    buildingPollRef.current += 1;
    const buildingPollId = buildingPollRef.current;
    setBuildingTimedOut(false);
    loadInFlightRef.current = true;
    loadKeyRef.current = key;

    /** Never let a later empty response wipe rows we already have for this query. */
    const applyDetailed = (payload) => {
      if (loadGen !== loadGenRef.current) return;
      setData((prev) => {
        if (!reportPayloadHasRows(payload) && reportPayloadHasRows(prev) && prev?._queryKey === key) {
          if (payload?.status === 'building' || payload?.status === 'partial') {
            return { ...prev, status: payload.status };
          }
          if (payload?.status !== 'ready' && payload?.status !== 'empty') return prev;
        }
        const next = payload ? { ...payload, _queryKey: key, _clientId: reportClientId } : payload;
        dataRef.current = next;
        return next;
      });
    };
    const applyProg = (payload) => {
      if (loadGen !== loadGenRef.current) return;
      setProgData((prev) => {
        if (!reportPayloadHasRows(payload) && reportPayloadHasRows(prev) && prev?._queryKey === key) {
          if (payload?.status === 'building' || payload?.status === 'partial') {
            return { ...prev, status: payload.status };
          }
          if (payload?.status !== 'ready' && payload?.status !== 'empty') return prev;
        }
        const next = payload ? { ...payload, _queryKey: key, _clientId: reportClientId } : payload;
        progDataRef.current = next;
        return next;
      });
    };

    const hasCached = reportPayloadHasRows(dataRef.current) || reportPayloadHasRows(progDataRef.current);
    if (!silent && !hasCached) {
      setLoading(true);
      setSlowLoad(false);
      clearTimeout(slowTimerRef.current);
      slowTimerRef.current = setTimeout(() => setSlowLoad(true), 8000);
    }
    setError(null);
    try {
      const cfg = resolveReportTableConfig(dims, mets);
      const dateFilters = {
        ...normalizeInventorySelections(applied || {}, {}, scopedNormOpts),
        startDate: applied.startDate || todayInit.startDate,
        endDate: applied.endDate || todayInit.endDate,
        reportDimensions: dims,
        reportMetrics: mets,
        country: applied.country,
        reportSettings: applied.reportSettings,
      };
      // Always request the full SQL-capped sample (fair per-day). Sending
      // limit:100 + allRows:false sorted DESC made 30d/3m/6m look like "today only".
      const reportFilters = { ...dateFilters, allRows: true };
      const singleClientId = reportClientId && !String(reportClientId).startsWith('merge:')
        ? reportClientId
        : null;
      let detailed;
      let programmatic;
      if (mergeIds?.length) {
        const detailParts = cfg.mode === 'inventory'
          ? await Promise.all(
            mergeIds.map((id) => reportsAPI.getDetailed(reportFilters, { clientId: id }).catch(() => null))
          )
          : [];
        const progParts = cfg.mode === 'programmatic'
          ? await Promise.all(
            mergeIds.map((id) => reportsAPI.getProgrammatic(reportFilters, { clientId: id }).catch(() => null))
          )
          : [];
        detailed = cfg.mode === 'inventory' ? mergeDashboardResponses(detailParts) : null;
        programmatic = cfg.mode === 'programmatic' ? mergeDashboardResponses(progParts) : null;
      } else {
        const clientCfg = singleClientId ? { clientId: singleClientId } : {};
        [detailed, programmatic] = await Promise.all([
          cfg.mode === 'inventory' ? reportsAPI.getDetailed(reportFilters, clientCfg) : Promise.resolve(null),
          cfg.mode === 'programmatic' ? reportsAPI.getProgrammatic(reportFilters, clientCfg).catch(() => null) : Promise.resolve(null),
        ]);
      }
      if (loadGen !== loadGenRef.current) return;
      applyDetailed(detailed);
      applyProg(programmatic);
      if (reportClientId) {
        reportCacheRef.current.set(String(reportClientId), {
          data: detailed ? { ...detailed, _queryKey: key, _clientId: reportClientId } : null,
          progData: programmatic ? { ...programmatic, _queryKey: key, _clientId: reportClientId } : null,
          key,
        });
      }
      setLastUpdated(nowTimeInTZ());
      setFetchedAt(Date.now());
      // Only poll when we truly have no usable data yet (don't flash building over good rows).
      const needsPoll = (!silent)
        && !reportPayloadHasRows(detailed)
        && !reportPayloadHasRows(programmatic)
        && (
          detailed?.status === 'building'
          || programmatic?.status === 'building'
        );
      if (needsPoll) {
        let tries = 0;
        const poll = async () => {
          if (buildingPollId !== buildingPollRef.current) return;
          tries += 1;
          // ~3 min. Past that the job is stuck or has nothing to return; show the
          // empty-result card instead of an hourglass that never goes away.
          if (tries > BUILDING_POLL_MAX_TRIES) {
            setBuildingTimedOut(true);
            return;
          }
          await new Promise((r) => setTimeout(r, 5000));
          if (buildingPollId !== buildingPollRef.current) return;
          try {
            const [againDetailed, againProg] = await Promise.all([
              cfg.mode === 'inventory' ? reportsAPI.getDetailed(reportFilters, clientCfg) : Promise.resolve(null),
              cfg.mode === 'programmatic'
                ? reportsAPI.getProgrammatic(reportFilters, clientCfg).catch(() => null)
                : Promise.resolve(null),
            ]);
            if (buildingPollId !== buildingPollRef.current) return;
            if (againDetailed) applyDetailed(againDetailed);
            if (againProg) applyProg(againProg);
            const gotRows = reportPayloadHasRows(againDetailed) || reportPayloadHasRows(againProg);
            const stillBuilding = (
              !gotRows
              && (
                againDetailed?.status === 'building'
                || againProg?.status === 'building'
              )
            );
            if (stillBuilding) {
              poll();
              return;
            }
            setLastUpdated(nowTimeInTZ());
            setFetchedAt(Date.now());
            setSlowLoad(false);
          } catch (_) { /* keep last payload */ }
        };
        poll();
      }
    } catch (err) {
      if (loadGen !== loadGenRef.current) return;
      logErrorForDebug(err, 'Reporting load');
      const status = err?.status ?? err?.response?.status ?? null;
      // Auth/permission / timeout / server errors — show error. Do not fake "incompatible".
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
        setError(getUserFacingMessage(err, 'Could not load the report. Please try again or narrow your filters.'));
        if (!reportPayloadHasRows(dataRef.current)) {
          setData(null);
          setProgData(null);
        }
      } else {
        setError(null);
        setData({
          rows: [],
          summary: { totalRevenue: 0, totalDomains: 0, offeredRecords: 0 },
          trend: [],
          reportWarning: 'incompatible',
          reportWarningSkipped: [
            ...dims.map((id) => dimensionLabel(id)),
            ...mets.map((id) => metricLabel(id)),
          ],
          _queryKey: key,
        });
        setProgData(null);
        setLastUpdated(nowTimeInTZ());
        setFetchedAt(Date.now());
      }
    } finally {
      if (loadGen === loadGenRef.current) {
        loadInFlightRef.current = false;
        if (!silent) {
          setLoading(false);
          setSlowLoad(false);
          clearTimeout(slowTimerRef.current);
        }
      }
    }
  }, [applied, todayInit.startDate, todayInit.endDate, canGenerate, scopedNormOpts, reportClientId, mergeIds]);

  const appliedQueryKey = useMemo(() => reportingAppliedKey(applied), [applied]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  useEffect(() => {
    progDataRef.current = progData;
  }, [progData]);

  useEffect(() => {
    if (!canGenerate) return;
    // Don't load anything until the user has applied a filter at least once.
    if (!hasApplied) return;
    if (skipInitialLoadRef.current) {
      skipInitialLoadRef.current = false;
      // Paint cache, then refresh so F5 never sticks on stale report rows.
      loadRef.current(true);
      return;
    }
    reportCacheRef.current.clear();
    loadRef.current();
    setPage(1);
  }, [canGenerate, appliedQueryKey, hasApplied]);

  // Soft network switch from sidebar — keep scroll, swap cache, refresh silently.
  const reportClientIdRef = useRef(reportClientId);
  useEffect(() => {
    if (!hasApplied) return;
    const prev = reportClientIdRef.current;
    reportClientIdRef.current = reportClientId;
    if (!reportClientId || String(prev) === String(reportClientId)) return;
    setCatalog([]);
    const cached = reportCacheRef.current.get(String(reportClientId));
    if (cached && cached.key?.startsWith(reportingAppliedKey(applied))) {
      setData(cached.data);
      dataRef.current = cached.data;
      setProgData(cached.progData);
      progDataRef.current = cached.progData;
      setLoading(false);
    } else {
      setData(null);
      dataRef.current = null;
      setProgData(null);
      progDataRef.current = null;
    }
    loadRef.current(true);
  }, [reportClientId, hasApplied, applied]);
  useEffect(() => {
    if (!canGenerate) return;
    if (!data || !fetchedAt) return;
    // Persist overview + applied filters so refresh keeps card values.
    dispatch(saveReportPage({
      pageKey: 'reporting',
      payload: {
        userId: user?.id,
        clientId: reportClientId || user?.clientId || null,
        applied, data, progData, catalog, fetchedAt, lastUpdated,
        preset, startDate, endDate, country, domain, site, domainName, domainId,
        search, page, filtersOpen, breakdownOpen, chipsExpanded,
        reportDimensions, reportMetrics, reportSettings,
      },
    }));
  }, [
    dispatch, user?.id, reportClientId, applied, data, progData, catalog, fetchedAt, lastUpdated,
    preset, startDate, endDate, country, domain, site, domainName, domainId,
    search, page, filtersOpen, breakdownOpen, chipsExpanded,
    reportDimensions, reportMetrics, reportSettings,
  ]);

  // Capture the full row set as the option catalogue whenever an UNFILTERED
  // report loads (no inventory filter applied), so the dropdowns always have the
  // complete list to cascade from.
  useEffect(() => {
    if (!data?.rows) return;
    if (applied.domain?.length || applied.site?.length || applied.domainName?.length || applied.domainId?.length) return;
    setCatalog(data.rows);
  }, [data, applied.domain, applied.site, applied.domainName, applied.domainId]);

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
    // Domain users: granted domain/site/app lists are already on the session user.
    if (filterVisibility.isScopedUser) {
      setCatalogLoading(false);
      return;
    }
    if (!force && catalog.length) return;
    setCatalogLoading(true);
    try {
      const res = await reportsAPI.getFilterCatalog(reportClientId || user?.clientId);
      applyCatalogResponse(res);
    } catch (err) {
      logErrorForDebug(err, 'Reporting filter catalog');
      setError(getUserFacingMessage(err, 'Could not load filter options. Please refresh the page.'));
    } finally { setCatalogLoading(false); }
  }, [catalog.length, applyCatalogResponse, filterVisibility.isScopedUser, user?.clientId, reportClientId]);

  useEffect(() => {
    if (!canGenerate) return;
    if (filterVisibility.isScopedUser) {
      setCatalogLoading(false);
      return undefined;
    }
    let cancelled = false;
    setCatalogLoading(true);
    reportsAPI.getFilterCatalog(reportClientId || user?.clientId)
      .then((res) => { if (!cancelled) applyCatalogResponse(res); })
      .catch((err) => {
        if (!cancelled) {
          logErrorForDebug(err, 'Reporting filter catalog (initial)');
          setError(getUserFacingMessage(err, 'Could not load filter options. Please refresh the page.'));
        }
      })
      .finally(() => { if (!cancelled) setCatalogLoading(false); });
    return () => { cancelled = true; };
  }, [applyCatalogResponse, canGenerate, filterVisibility.isScopedUser, user?.clientId, reportClientId]);
  // Selections keyed by filter field; drives bidirectional cascading so picking
  // any filter instantly narrows the other three (no Generate needed).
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
  const catalogBusy = !filterVisibility.isScopedUser && catalogLoading;

  const showNoDomainsNote = !isAdmin(user) && (!inventoryAssigned || noDomainsAssigned);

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

  // Columns the table auto-shows for the current inventory (breakdown) filters.
  // App ID pulls in BOTH App ID + App names (matches real GAM's default app
  // report), so every app resolves + is counted and revenue totals stay correct.
  const autoInventoryDims = useMemo(() => {
    const dims = [];
    if (country?.length) dims.push('country_name');
    if (domain?.length) dims.push('domain');
    if (site?.length) dims.push('site_name');
    if (domainName?.length) dims.push('ad_unit_name');
    if (domainId?.length) {
      dims.push('mobile_app_resolved_id');
      dims.push('mobile_app_name');
    }
    if (dims.length) dims.unshift('date');
    return dims;
  }, [country, domain, site, domainName, domainId]);

  // Mirror those auto columns into the Report Builder dimension picker so they
  // show as already selected — the user never has to re-check them (and can't
  // accidentally break the report by selecting only part of the set). Manual
  // dimension choices are preserved, except sticky default Domain/Site are
  // dropped for App-only filters so App×Country stays on the app_id slice.
  const autoDimsRef = useRef([]);
  useEffect(() => {
    setReportDimensions((prev) => {
      const prevAuto = autoDimsRef.current;
      const appOnly = Boolean(domainId?.length)
        && !(domain?.length)
        && !(site?.length)
        && !(domainName?.length);
      let manual = (prev || []).filter(
        (d) => !prevAuto.includes(d) && !autoInventoryDims.includes(d)
      );
      if (appOnly) {
        manual = manual.filter((d) => d !== 'domain' && d !== 'site_name' && d !== 'url_name');
      }
      const next = [...autoInventoryDims, ...manual];
      // Keep Dashboard-like date×domain×site defaults when nothing is selected.
      if (!next.length && !appOnly) return [...DEFAULT_REPORT_DIMENSIONS];
      return next;
    });
    autoDimsRef.current = autoInventoryDims;
  }, [autoInventoryDims, domainId, domain, site, domainName]);

  // Load the (lightweight) country list once for the filter dropdown.
  useEffect(() => {
    if (!canGenerate) return;
    reportsAPI.getCountries()
      .then((list) => setCountryOptions(Array.isArray(list) ? list : []))
      .catch(() => setCountryOptions([]))
      .finally(() => setCountryLoading(false));
  }, [canGenerate]);

  // Realtime auto-refresh for overview cards + any applied report
  useEffect(() => {
    if (!canGenerate) return undefined;
    if (!hasApplied) return undefined;
    if (!resolveReportingQuery(applied)) return undefined;
    pollRef.current = setInterval(() => load(true), POLL_MS);
    return () => clearInterval(pollRef.current);
  }, [load, appliedQueryKey, canGenerate, hasApplied]);

  // Default metrics always allow Apply; scoped users still need inventory when they clear defaults.
  const inventoryDraft = useMemo(
    () => ({ domain, site, domainName, domainId }),
    [domain, site, domainName, domainId]
  );
  const canRunReport = Boolean(resolveReportingQuery({
    reportDimensions, reportMetrics, domain, site, domainName, domainId, country,
  })) && (!filterVisibility.isScopedUser || draftHasInventorySelection(inventoryDraft)
    || reportDimensions.length || reportMetrics.length);
  const customDatesIncomplete = isCustomRangeIncomplete(preset, startDate, endDate);
  useEffect(() => {
    if (!canRunReport) {
      setFiltersOpen(true);
    }
  }, [canRunReport]);

  const applyPreset = (p) => {
    if (dateFilterLocked) return;
    if (dateRestriction && !isPresetAllowedForRestriction(p, dateRestriction)) return;
    setPreset(p);
    if (p === 'custom') {
      setStartDate('');
      setEndDate('');
      setBreakdownOpen(true);
      loadCatalog(true);
      return;
    }
    // Predefined range: immediately update applied → triggers load() automatically.
    const r = clampPresetRange(p, dateRestriction);
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    setPage(1);
    setChipsExpanded(false);
    if (resolveReportingQuery({ ...applied, startDate: r.startDate, endDate: r.endDate })) {
      setData(null);
      setProgData(null);
    }
    // Keep inventory + dims/metrics — only update dates (do not rebuild full scoped inventory).
    setApplied((prev) => ({
      ...prev,
      startDate: r.startDate,
      endDate: r.endDate,
    }));
    if (scopedAutoLoad || hasApplied) {
      setHasApplied(true);
    }
  };

  const applyFilter = () => {
    if (!canRunReport) return;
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
    setData(null);
    setProgData(null);
    setHasApplied(true);
    setActiveQuickView(null);
    setSegmentFilter(null);
    // Keep Select-All sentinel in UI; API path normalizes to [].
    setApplied({
      ...dates,
      country,
      domainName,
      domainId,
      domain,
      site,
      reportDimensions,
      reportMetrics,
      reportSettings,
    });
    persistRecentFilter();
    saveLastPageFilters(LAST_FILTER_PAGES.reporting, {
      preset,
      startDate: dates.startDate,
      endDate: dates.endDate,
      country,
      domain,
      site,
      domainName,
      domainId,
      reportDimensions,
      reportMetrics,
      reportSettings,
    }, user?.id);
    setFiltersOpen(false);
    setChipsExpanded(false);
    loadCatalog(true);
    const qs = encodeReportShare({
      preset,
      startDate: dates.startDate,
      endDate: dates.endDate,
      domain,
      site,
      domainName,
      domainId,
      country,
      reportDimensions,
      reportMetrics,
    });
    setSearchParams(qs ? new URLSearchParams(qs) : {}, { replace: true });
    const rangeLabel = dates.startDate === dates.endDate
      ? dates.startDate
      : `${dates.startDate} → ${dates.endDate}`;
    showToast({ message: `Loaded ${rangeLabel}`, replaceKey: 'filter-loaded' });
  };

  const applyQuickView = (view) => {
    if (!canFilter || !view) return;
    if (view.preset === 'today' && !view.dims && !view.mets) {
      setActiveQuickView(view.id);
      applyPreset('today');
      // applyPreset() only flips hasApplied when a report was already applied or
      // inventory auto-loads — so on a fresh, never-applied session this quick
      // view needs to force it itself, mirroring the branch below.
      if (!dateFilterLocked && (!dateRestriction || isPresetAllowedForRestriction('today', dateRestriction))) {
        setHasApplied(true);
      }
      return;
    }
    if (dateRestriction && view.preset && !isPresetAllowedForRestriction(view.preset, dateRestriction)) {
      return;
    }
    const dates = view.preset && view.preset !== 'custom'
      ? clampPresetRange(view.preset, dateRestriction)
      : clampDateRange(startDate, endDate, dateRestriction);
    const nextDims = view.dims?.length ? view.dims : reportDimensions;
    const nextMets = view.mets?.length ? view.mets : reportMetrics;
    setActiveQuickView(view.id);
    setSegmentFilter(null);
    if (view.preset) setPreset(view.preset);
    setStartDate(dates.startDate);
    setEndDate(dates.endDate);
    setReportDimensions(nextDims);
    setReportMetrics(nextMets);
    setPage(1);
    setData(null);
    setProgData(null);
    setHasApplied(true);
    setChipsExpanded(false);
    setApplied({
      startDate: dates.startDate,
      endDate: dates.endDate,
      country,
      domain,
      site,
      domainName,
      domainId,
      reportDimensions: nextDims,
      reportMetrics: nextMets,
      reportSettings,
    });
  };

  const handleChartSegmentClick = useCallback((segment) => {
    if (!segment?.dimensionId || !segment?.value || segment.value === 'Others') return;
    setSegmentFilter((prev) => (
      prev?.dimensionId === segment.dimensionId && prev?.value === segment.value
        ? null
        : { dimensionId: segment.dimensionId, value: segment.value }
    ));
    setPage(1);
  }, []);

  const appliedChips = useMemo(
    () => buildAppliedFilterChips(applied, {
      countryOptions,
      domainOptions: domainRootOptions,
      siteOptions,
      adUnitOptions,
      appOptions,
    }),
    [applied, countryOptions, domainRootOptions, siteOptions, adUnitOptions, appOptions]
  );
  const allAppliedChips = useMemo(() => {
    // Only show dim/metric chips for non-default selections so reset clears all chips visually.
    const nonDefaultDims = (applied.reportDimensions || []).filter(d => !DEFAULT_REPORT_DIMENSIONS.includes(d));
    const nonDefaultMets = (applied.reportMetrics || []).filter(m => !DEFAULT_REPORT_METRICS.includes(m));
    return [
      ...appliedChips,
      ...dimensionsToChips(nonDefaultDims),
      ...metricsToChips(nonDefaultMets),
      ...reportSettingsToChips(applied.reportSettings || DEFAULT_REPORT_SETTINGS),
    ];
  }, [appliedChips, applied.reportDimensions, applied.reportMetrics, applied.reportSettings]);

  const toggleChipsExpanded = () => setChipsExpanded((v) => !v);

  const toggleFiltersPanel = () => {
    setFiltersOpen((open) => {
      const next = !open;
      if (!next) {
        setChipsExpanded(false);
        setBreakdownOpen(false);
      }
      return next;
    });
  };

  const scrollToReportBuilder = () => {
    setFiltersOpen(true);
    setBuilderOpen(true);
    window.setTimeout(() => {
      filterPanelRef.current
        ?.querySelector('.gam-report-builder-section')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  };

  const handleAddFilter = () => {
    scrollToReportBuilder();
  };

  const reportingQuery = useMemo(() => resolveReportingQuery(applied), [applied]);
  const hasUserReport = Boolean(reportingQuery);
  const effectiveAppliedDims = reportingQuery?.tableDims ?? reportingQuery?.dims ?? [];
  const effectiveAppliedMets = reportingQuery?.mets ?? [];
  const reportReady = hasApplied && hasUserReport && hasActiveReport(effectiveAppliedDims, effectiveAppliedMets);

  const serverSummary = data?.summary || progData?.summary || {};
  const summaryLoading = hasUserReport && (loading || (canGenerate && !data && !progData));
  const vis = {
    ...clientVis,
    ...(data?.visibility || progData?.visibility || {}),
  };
  const canDownload = vis.download !== false;
  const canFilter = vis.filters !== false;
  const canReportBuilder = vis.reportBuilder !== false;

  // When GAM returns a partial-query warning, keep only dims/metrics that actually ran.
  // Prefer catalog ids (reportWarningUsedIds / reportWarningUsedMetricIds).
  const effectiveDims = useMemo(() => {
    if (!data?.reportWarning) return effectiveAppliedDims;

    const usedIds = new Set(
      (data.reportWarningUsedIds || []).map((s) => String(s).toLowerCase())
    );
    if (usedIds.size) {
      const matched = effectiveAppliedDims.filter((id) => usedIds.has(String(id).toLowerCase()));
      // Prefer matched columns; if ids don't align (legacy payloads), keep applied dims
      // so compatible rows still render.
      if (matched.length) return matched;
      if (Array.isArray(data?.rows) && data.rows.length) return effectiveAppliedDims;
    }

    const LABEL_ALIASES = {
      'app id': ['app id', 'package name'],
      'app names': ['app names', 'app name'],
    };
    const usedLabels = new Set(
      (data.reportWarningUsed || []).map((s) => String(s).toLowerCase())
    );
    if (usedLabels.size) {
      const matched = effectiveAppliedDims.filter((id) => {
        const label = dimensionLabel(id).toLowerCase();
        if (usedLabels.has(label)) return true;
        const aliases = LABEL_ALIASES[label] || [];
        return aliases.some((a) => usedLabels.has(a));
      });
      if (matched.length) return matched;
      if (Array.isArray(data?.rows) && data.rows.length) return effectiveAppliedDims;
    }
    return effectiveAppliedDims;
  }, [effectiveAppliedDims, data]);

  const effectiveMets = useMemo(() => {
    const substitutions = Array.isArray(data?.reportWarningSubstitutions)
      ? data.reportWarningSubstitutions
      : [];
    const applySubs = (ids) => (ids || []).map((id) => {
      const hit = substitutions.find((s) => String(s.from).toLowerCase() === String(id).toLowerCase());
      return hit?.to || id;
    });

    if (!data?.reportWarning) {
      return substitutions.length ? applySubs(effectiveAppliedMets) : effectiveAppliedMets;
    }
    const usedMetIds = new Set(
      (data.reportWarningUsedMetricIds || []).map((s) => String(s).toLowerCase())
    );
    if (usedMetIds.size) {
      const swapped = applySubs(effectiveAppliedMets);
      const matched = swapped.filter((id) => usedMetIds.has(String(id).toLowerCase()));
      // Auto-substituted metrics (e.g. Programmatic eligible ad requests) may not
      // be in the user's selection — append any used ids we still need to show.
      for (const id of usedMetIds) {
        if (!matched.some((m) => String(m).toLowerCase() === id)) {
          const fromApplied = swapped.find((m) => String(m).toLowerCase() === id);
          matched.push(fromApplied || id);
        }
      }
      if (matched.length) return matched;
      if (Array.isArray(data?.rows) && data.rows.length) return swapped;
    }
    // Partial response without metric ids: drop metrics listed as skipped by label.
    const skipped = new Set(
      (data.reportWarningSkipped || []).map((s) => String(s).toLowerCase())
    );
    if (!skipped.size) return applySubs(effectiveAppliedMets);
    const kept = applySubs(effectiveAppliedMets).filter((id) => {
      const label = String(metricLabel(id)).toLowerCase();
      if (skipped.has(label)) return false;
      // "Total ad requests → Programmatic …" chips should not hide the substitute.
      for (const s of skipped) {
        if (s.startsWith(`${label} →`)) return false;
      }
      return true;
    });
    return kept.length ? kept : applySubs(effectiveAppliedMets);
  }, [effectiveAppliedMets, data]);

  const tableConfig = useMemo(
    () => resolveReportTableConfig(effectiveDims, effectiveMets),
    [effectiveDims, effectiveMets]
  );
  const reportColumns = useMemo(
    () => buildReportColumns(tableConfig.dimensions, tableConfig.metrics, vis),
    [tableConfig, vis]
  );

  const tableRows = useMemo(() => {
    if (tableConfig.mode === 'none') return [];
    // When there's a warning, prefer partial result rows; otherwise use mode source.
    const raw = data?.reportWarning && Array.isArray(data?.rows) && data.rows.length
      ? data.rows
      : tableConfig.mode === 'programmatic'
        ? (progData?.rows || [])
        : (data?.rows || []);
    const enriched = enrichReportRows(raw, tableConfig.dimensions, tableConfig.metrics);
    // Roll up to visible columns so site × country isn't split by hidden domain_id variants.
    const rolled = aggregateRowsByColumns(enriched, reportColumns);
    if (tableConfig.mode === 'inventory') return rolled;
    return sortRowsByCompleteness(rolled, reportColumns);
  }, [tableConfig, progData, data, reportColumns]);

  const displayRows = useMemo(() => {
    if (!segmentFilter?.dimensionId || !segmentFilter?.value) return tableRows;
    return tableRows.filter((row) => (
      rowMatchesChartDimension(row, segmentFilter.dimensionId, segmentFilter.value)
    ));
  }, [tableRows, segmentFilter]);

  useEffect(() => {
    setSegmentFilter(null);
  }, [applied]);

  const totalRecordCount = tableRows.length;

  // Cards come from the rows the table is showing; the server summary only fills in before any rows exist.
  const summary = useMemo(
    () => (displayRows.length
      ? { ...serverSummary, ...summarizeReportingRows(displayRows, reportColumns) }
      : serverSummary),
    [displayRows, reportColumns, serverSummary]
  );

  // Only treat as "no data" when the report is empty. If GAM returned a partial
  // compatible subset, still show those rows and warn about what was skipped.
  const skippedChips = useMemo(() => {
    if (data?.reportWarningSkipped?.length) return data.reportWarningSkipped;
    return [];
  }, [data?.reportWarningSkipped]);

  const unavailableChips = useMemo(() => {
    if (skippedChips.length) return skippedChips;
    if (!loading && reportReady && totalRecordCount === 0 && data) {
      return [
        ...effectiveAppliedDims.map((id) => dimensionLabel(id)),
        ...effectiveAppliedMets.map((id) => metricLabel(id)),
      ];
    }
    return [];
  }, [
    skippedChips,
    data,
    loading,
    reportReady,
    totalRecordCount,
    effectiveAppliedDims,
    effectiveAppliedMets,
  ]);

  const stillBuilding = Boolean(
    (data?.status === 'building' || progData?.status === 'building')
    && !buildingTimedOut
    && totalRecordCount === 0
  );

  const showNoReportCard = Boolean(
    reportReady
    && !loading
    && totalRecordCount === 0
    && (data || progData)
    && !stillBuilding
  );

  /**
   * The report ran and simply had nothing to return — different message from
   * "these dimensions can't be combined".
   */
  const isEmptyResult = Boolean(
    showNoReportCard
    && (buildingTimedOut || data?.status === 'empty' || progData?.status === 'empty')
    && !skippedChips.length
  );

  const clearIncompatibleReporting = () => {
    const skip = new Set(unavailableChips.map((s) => String(s).toLowerCase()));
    const subFrom = new Set(
      (data?.reportWarningSubstitutions || []).map((s) => String(s.from).toLowerCase())
    );
    // Chips like "Total ad requests → Programmatic eligible ad requests"
    for (const chip of unavailableChips) {
      const left = String(chip).split('→')[0].trim().toLowerCase();
      if (left) skip.add(left);
    }
    const nextDims = reportDimensions.filter((id) => (
      !skip.has(String(dimensionLabel(id)).toLowerCase()) && !skip.has(String(id).toLowerCase())
    ));
    const nextMets = reportMetrics.filter((id) => {
      const key = String(id).toLowerCase();
      if (subFrom.has(key)) return false;
      return !skip.has(String(metricLabel(id)).toLowerCase()) && !skip.has(key);
    });
    const dropDomain = skip.has('domain name');
    const dropSite = skip.has('site');
    const dropAd = skip.has('ad unit');
    const dropApp = skip.has('app id');
    if (dropDomain) setDomain([]);
    if (dropSite) setSite([]);
    if (dropAd) setDomainName([]);
    if (dropApp) setDomainId([]);
    setReportDimensions(nextDims);
    if (nextMets.length) setReportMetrics(nextMets);
    setHasApplied(true);
    setApplied((prev) => ({
      ...prev,
      reportDimensions: nextDims,
      reportMetrics: nextMets.length ? nextMets : prev.reportMetrics,
      domain: dropDomain ? [] : prev.domain,
      site: dropSite ? [] : prev.site,
      domainName: dropAd ? [] : prev.domainName,
      domainId: dropApp ? [] : prev.domainId,
    }));
    showToast({ message: 'Removed incompatible fields' });
  };

  const showPartialCompatWarning = Boolean(
    reportReady
    && !loading
    && totalRecordCount > 0
    && skippedChips.length > 0
  );

  // Keep cards/table visible during refresh if we already have rows (don't gate on !loading).
  const hasReportData = totalRecordCount > 0;
  const showSummaryCards = canGenerate && hasApplied && (hasReportData || loading);
  // Only show the hourglass when we are waiting AND have nothing useful on screen yet.
  const showBuildingBanner = Boolean(stillBuilding && !hasReportData);

  const handleRemoveChip = (chip) => {
    if (chip.field === 'date') {
      const r = defaultReportRangeForUser(user);
      setPreset('today');
      setStartDate(r.startDate);
      setEndDate(r.endDate);
      setData(null);
      setProgData(null);
      setApplied(prev => ({ ...prev, startDate: r.startDate, endDate: r.endDate }));
      return;
    }
    if (chip.field === 'dimension') {
      const nextDims = (applied.reportDimensions || []).filter((d) => d !== chip.value);
      setReportDimensions(nextDims);
      setApplied((prev) => ({ ...prev, reportDimensions: nextDims }));
      return;
    }
    if (chip.field === 'metric') {
      const nextMets = (applied.reportMetrics || []).filter((m) => m !== chip.value);
      setReportMetrics(nextMets);
      setApplied((prev) => ({ ...prev, reportMetrics: nextMets }));
      return;
    }
    if (chip.field === 'reportSetting' && chip.settingKey) {
      const nextSettings = {
        ...(applied.reportSettings || DEFAULT_REPORT_SETTINGS),
        [chip.settingKey]: DEFAULT_REPORT_SETTINGS[chip.settingKey],
      };
      setReportSettings(nextSettings);
      setApplied((prev) => ({ ...prev, reportSettings: nextSettings }));
      return;
    }
    const draft = { startDate, endDate, country, domain, site, domainName, domainId };
    const { nextApplied, nextDraft } = removeFilterChip(applied, draft, chip, {
      countryOptions,
      domainOptions: domainRootOptions,
      siteOptions,
      adUnitOptions,
      appOptions,
    });
    setCountry(nextDraft.country || []);
    setDomain(nextDraft.domain || []);
    setSite(nextDraft.site || []);
    setDomainName(nextDraft.domainName || []);
    setDomainId(nextDraft.domainId || []);
    setApplied(nextApplied);
  };

  const reset = () => {
    undoSnapRef.current = {
      preset, startDate, endDate, country, domain, site, domainName, domainId,
      reportDimensions, reportMetrics, reportSettings, applied, hasApplied,
    };
    const r = defaultReportRangeForUser(user);
    setPreset('today');
    setStartDate(r.startDate);
    setEndDate(r.endDate);
    setCountry([]);
    setDomain([]);
    setSite([]);
    setDomainName([]);
    setDomainId([]);
    setReportDimensions([...DEFAULT_REPORT_DIMENSIONS]);
    setReportMetrics([...DEFAULT_REPORT_METRICS]);
    setReportSettings(DEFAULT_REPORT_SETTINGS);
    setFiltersOpen(!filterVisibility.isScopedUser);
    setBreakdownOpen(true);
    setChipsExpanded(false);
    setSearch('');
    setPage(1);
    setData(null);
    setProgData(null);
    setFetchedAt(null);
    setHasApplied(false);
    setLoading(false);
    setError(null);
    clearRecentFilters(user?.id);
    setRecentFilters([]);
    setActiveQuickView(null);
    setSegmentFilter(null);
    clearLastPageFilters(LAST_FILTER_PAGES.reporting, user?.id);
    dispatch(saveReportPage({ pageKey: 'reporting', payload: null }));
    setApplied({
      ...r,
      ...EMPTY_INVENTORY_FILTERS,
      country: [],
      reportDimensions: [...DEFAULT_REPORT_DIMENSIONS],
      reportMetrics: [...DEFAULT_REPORT_METRICS],
      reportSettings: DEFAULT_REPORT_SETTINGS,
    });
    setSearchParams({}, { replace: true });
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
        setCountry(snap.country || []);
        setDomain(snap.domain || []);
        setSite(snap.site || []);
        setDomainName(snap.domainName || []);
        setDomainId(snap.domainId || []);
        setReportDimensions(snap.reportDimensions || []);
        setReportMetrics(snap.reportMetrics || [...DEFAULT_REPORT_METRICS]);
        setReportSettings(snap.reportSettings || DEFAULT_REPORT_SETTINGS);
        setApplied(snap.applied);
        setHasApplied(snap.hasApplied);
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
      country: applied?.country || country,
      reportDimensions: applied?.reportDimensions || reportDimensions,
      reportMetrics: applied?.reportMetrics || reportMetrics,
    });
    showToast({ message: 'Link copied — opens this exact report' });
  };

  useReportHotkeys({
    enabled: canGenerate && canFilter,
    onApply: () => {
      if (!canRunReport) return;
      applyFilter();
    },
    onReset: reset,
  });

  /**
   * Every row of the applied report for CSV / Excel. The table on screen is a capped sample of big reports
   * (response.pagination.truncated), so the export asks the server again with exportAll, then runs the rows
   * through the same enrich / roll-up steps as the table. Returns null when the rows on screen are all there is
   * (merged networks and programmatic reports keep using them).
   */
  const fetchAllRowsForExport = useCallback(async () => {
    const query = hasApplied ? resolveReportingQuery(applied) : null;
    if (!query || tableConfig.mode !== 'inventory' || mergeIds?.length) return null;
    const singleClientId = reportClientId && !String(reportClientId).startsWith('merge:') ? reportClientId : null;
    const payload = await reportsAPI.getDetailed({
      ...normalizeInventorySelections(applied || {}, {}, scopedNormOpts),
      startDate: applied.startDate || todayInit.startDate,
      endDate: applied.endDate || todayInit.endDate,
      reportDimensions: query.dims,
      reportMetrics: query.mets,
      country: applied.country,
      reportSettings: applied.reportSettings,
      allRows: true,
      exportAll: true,
    }, { ...(singleClientId ? { clientId: singleClientId } : {}), timeout: 10 * 60 * 1000 });
    if (!payload || payload.status === 'building' || !Array.isArray(payload.rows)) return null;
    const enriched = enrichReportRows(payload.rows, tableConfig.dimensions, tableConfig.metrics);
    let rows = aggregateRowsByColumns(enriched, reportColumns);
    if (segmentFilter?.dimensionId && segmentFilter?.value) {
      rows = rows.filter((row) => rowMatchesChartDimension(row, segmentFilter.dimensionId, segmentFilter.value));
    }
    return {
      rows,
      truncated: Boolean(payload.pagination?.truncated),
      totalRows: payload.pagination?.offeredRecords ?? payload.pagination?.totalRows ?? rows.length,
    };
  }, [hasApplied, applied, tableConfig, mergeIds, reportClientId, scopedNormOpts, todayInit, reportColumns, segmentFilter]);

  /** Rows to write: the full report when the screen shows a capped sample, else what is on screen. */
  const exportBody = async () => {
    let rows = displayRows;
    let note = '';
    if (data?.pagination?.truncated) {
      showToast({ message: 'Preparing the full export…' });
      try {
        const full = await fetchAllRowsForExport();
        if (full && full.rows.length >= displayRows.length) {
          rows = full.rows;
          if (full.truncated) {
            note = ` — export limit reached, narrow the filters for the rest (${Number(full.totalRows).toLocaleString()} rows exist)`;
          }
        }
      } catch (err) {
        note = ' — could not fetch the full report, exported the rows on screen';
      }
    }
    return { body: rows.map((r) => reportColumns.map((col) => exportCellValue(col, r))), note };
  };

  const downloadCSV = async () => {
    const headers = reportColumns.map((c) => c.label);
    const { body, note } = await exportBody();
    downloadCsv(`report_${applied.startDate}_${applied.endDate}`, headers, body);
    showToast({ message: `Downloaded ${body.length.toLocaleString()} rows (CSV)${note}` });
  };

  const downloadXls = async () => {
    const headers = reportColumns.map((c) => c.label);
    const { body, note } = await exportBody();
    downloadExcel(`report_${applied.startDate}_${applied.endDate}`, headers, body, 'Report');
    showToast({ message: `Downloaded ${body.length.toLocaleString()} rows (Excel)${note}` });
  };

  if (!canGenerate) {
    return (
      <div className="reporting-page reporting-page-v2">
        <PageHeader
          title="Reporting"
          subtitle="Build custom GAM reports with dimensions, metrics and filters."
        />
        <AccessRestricted title={NO_VIEW_REPORTS_TITLE} message={NO_VIEW_REPORTS_MSG} />
      </div>
    );
  }

  const activeFilterCount = [
    ...(applied.country?.length ? [1] : []),
    ...(applied.domain?.length && !isAllSelection(applied.domain) ? [1] : []),
    ...(applied.site?.length && !isAllSelection(applied.site) ? [1] : []),
    ...(applied.domainName?.length && !isAllSelection(applied.domainName) ? [1] : []),
    ...(applied.domainId?.length && !isAllSelection(applied.domainId) ? [1] : []),
  ].length;
  const totalActiveFilters = activeFilterCount
    + ((applied.reportDimensions || []).filter(d => !DEFAULT_REPORT_DIMENSIONS.includes(d)).length > 0 ? 1 : 0)
    + ((applied.reportMetrics || []).filter(m => !DEFAULT_REPORT_METRICS.includes(m)).length > 0 ? 1 : 0);

  return (
    <div className="reporting-page reporting-page-v2">
      {/* ── Page Header — shared PageHeader card, matching the ROI page header ── */}
      <PageHeader
        title="Reporting"
        subtitle="Build custom GAM reports with dimensions, metrics and filters."
        summary={hasApplied
          ? (() => {
              const parts = [];
              if (applied.startDate && applied.endDate) {
                parts.push(applied.startDate === applied.endDate ? applied.startDate : `${applied.startDate} to ${applied.endDate}`);
              }
              const dimCount = (applied.reportDimensions || []).length;
              const metCount = (applied.reportMetrics || []).length;
              if (dimCount) parts.push(`${dimCount} dimension${dimCount === 1 ? '' : 's'}`);
              if (metCount) parts.push(`${metCount} metric${metCount === 1 ? '' : 's'}`);
              return parts.join(' · ') || 'Report applied';
            })()
          : 'Choose dates, dimensions and metrics to generate a report'}
      >
        {canFilter && (
          <>
            <button type="button" className="btn-outline-action" onClick={handleCopyLink} title="Shareable link — opens this exact report (dates, filters, dimensions & metrics) for anyone who opens it">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              Copy link
            </button>
            <span title="Save report — stores dates, filters, dimensions and metrics together. Reopen it from the Presets page.">
              <SavePresetButton
                page={PRESET_PAGES.reporting}
                userId={user?.id}
                getSnapshot={getPresetSnapshot}
                disabled={!canFilter}
                variant="primary"
              />
            </span>
          </>
        )}
      </PageHeader>
      {dateRestriction && (
        <div className="rp-restriction">
          {dateFilterLocked
            ? `Data locked to: ${formatDateRestrictionLabel(dateRestriction)}`
            : `Allowed filter window: ${formatDateRestrictionLabel(dateRestriction)}`}
        </div>
      )}
      <TimezoneNote info={data?.timezone || progData?.timezone} />

      {/* ── Quick Views ── */}
      <div className="rp-quick-views" role="group" aria-label="Quick views">
        <span className="rp-quick-views-label">Quick views</span>
        {QUICK_VIEWS.map((view) => (
          <button
            key={view.id}
            type="button"
            className={`rp-quick-pill${activeQuickView === view.id ? ' active' : ''}`}
            disabled={!canFilter || (view.preset && dateRestriction && !isPresetAllowedForRestriction(view.preset, dateRestriction))}
            onClick={() => applyQuickView(view)}
          >
            {view.label}
          </button>
        ))}
      </div>

      {/* ── Filter Panel ── */}
      <div className="rp-filter-panel" ref={filterPanelRef}>
        <button type="button" className="rp-filter-toggle" onClick={toggleFiltersPanel} aria-expanded={filtersOpen}>
          <span className="rp-filter-toggle-left">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
            Filters &amp; Report Builder
            {totalActiveFilters > 0 && <span className="rp-filter-toggle-count">{totalActiveFilters}</span>}
          </span>
          <span className="rp-filter-toggle-actions">
            <svg className={`rp-filter-toggle-icon${filtersOpen ? ' open' : ''}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </span>
        </button>

        {/* ── Top Action Bar — Apply Filter, Format and Saved filters live
             right under the header so they're reachable without scrolling
             past the whole filter form. ── */}
        {filtersOpen && canFilter && (
          <div className="rp-filter-actions-bar rp-filter-actions-bar--top">
            <div className="rp-filter-actions-left">
              <button type="button" className="rp-btn rp-btn--primary" onClick={applyFilter} disabled={!canFilter || !canRunReport}
                title={!canRunReport ? 'Select at least one dimension, metric, or inventory filter' : ''}>
                Apply Filter
              </button>
              <div className="rp-format-control" ref={settingsDropdownRef}>
                <button
                  type="button"
                  className={`rp-btn rp-btn--sm rp-format-btn${formatOpen ? ' is-open' : ''}`}
                  onClick={() => setFormatOpen((v) => !v)}
                  disabled={!canFilter}
                  title="Report layout, currency and ad unit view"
                >
                  <SettingsIcon size={13} />
                  Format
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                {formatOpen && (
                  <div className="rp-cfg-drop rp-cfg-drop--wide rp-format-drop">
                    <div className="rp-cfg-drop-head">Report Layout</div>
                    {REPORT_SETTINGS_OPTIONS.runTypes.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`rp-cfg-opt${reportSettings.runType === o.id ? ' selected' : ''}`}
                        onClick={() => setReportSettings({ ...reportSettings, runType: o.id })}
                      >
                        <span className="rp-cfg-opt-main">
                          <span className={`rp-cfg-dot${reportSettings.runType === o.id ? ' on' : ''}`} />
                          {o.label}
                        </span>
                        <span className="rp-cfg-opt-hint">
                          {o.id === 'totals' ? 'Aggregated totals without date rows' : 'One row per date in the report'}
                        </span>
                      </button>
                    ))}
                    <div className="rp-cfg-drop-head">Currency</div>
                    {REPORT_SETTINGS_OPTIONS.currencies.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`rp-cfg-opt${reportSettings.currency === o.id ? ' selected' : ''}`}
                        onClick={() => setReportSettings({ ...reportSettings, currency: o.id })}
                      >
                        <span className="rp-cfg-opt-main">
                          <span className={`rp-cfg-dot${reportSettings.currency === o.id ? ' on' : ''}`} />
                          {o.label}
                        </span>
                      </button>
                    ))}
                    <div className="rp-cfg-drop-head">Ad Unit View</div>
                    {REPORT_SETTINGS_OPTIONS.adUnitViews.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`rp-cfg-opt${reportSettings.adUnitView === o.id ? ' selected' : ''}`}
                        onClick={() => setReportSettings({ ...reportSettings, adUnitView: o.id })}
                      >
                        <span className="rp-cfg-opt-main">
                          <span className={`rp-cfg-dot${reportSettings.adUnitView === o.id ? ' on' : ''}`} />
                          {o.label}
                        </span>
                        <span className="rp-cfg-opt-hint">
                          {o.id === 'FLAT' ? 'All ad units shown at the same level' : 'Ad units grouped in a parent-child tree'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span title="Saved filters — remembers your inventory/country filters and report builder picks only, not the date range. Use the header's Save report instead to keep dates too.">
                <SavedFiltersBar
                  page={SAVED_FILTERS_PAGES.reporting}
                  userId={user?.id}
                  getSnapshot={getSavedFilterSnapshot}
                  onApply={handleApplySavedFilter}
                  canSave={canFilter}
                  disabled={!canFilter}
                />
              </span>
            </div>
          </div>
        )}

        {filtersOpen && (
          <div className="rp-filter-body">
            {/* ── Step 1: Date Range ── */}
            <div className="rp-filter-section">
              <div className="rp-filter-section-title">
                <span className="rp-step-num">1</span> Date Range
              </div>
              {!dateFilterLocked && (
                <div className="rp-date-selector" ref={datePickerRef}>
                  <button
                    type="button"
                    className={`rp-date-trigger${datePickerOpen ? ' open' : ''}`}
                    onClick={() => setDatePickerOpen((v) => !v)}
                    disabled={!canFilter}
                  >
                    <svg className="rp-date-trigger-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                    <span className="rp-date-trigger-text">
                      {preset === 'custom'
                        ? (startDate && endDate
                            ? (startDate === endDate ? startDate : `${startDate}  →  ${endDate}`)
                            : 'Select dates')
                        : (DATE_PRESETS.find((p) => p.id === preset)?.label || 'Select range')}
                    </span>
                    <svg className={`rp-date-trigger-chevron${datePickerOpen ? ' open' : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
                  </button>
                  {datePickerOpen && (
                    <div className="rp-date-popover">
                      <div className="rp-date-popover-presets">
                        <div className="rp-date-popover-label">Quick select</div>
                        <div className="rp-date-popover-grid">
                          {(allowedDatePresets(dateRestriction, DATE_PRESETS)).map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`rp-date-option${preset === p.id ? ' active' : ''}${p.id === 'custom' ? ' rp-date-option--custom' : ''}`}
                              onClick={() => {
                                applyPreset(p.id);
                                if (p.id !== 'custom') setDatePickerOpen(false);
                              }}
                              disabled={!canFilter || (dateRestriction && !isPresetAllowedForRestriction(p.id, dateRestriction))}
                            >
                              {p.id !== 'custom' && (
                                <span className={`rp-date-option-radio${preset === p.id ? ' checked' : ''}`} />
                              )}
                              <span>{p.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      {preset === 'custom' && (
                        <div className="rp-date-popover-custom">
                          <div className="rp-date-popover-label">Custom range</div>
                          <div className="rp-date-custom-row">
                            <div className="rp-date-custom-field">
                              <label>From</label>
                              <input type="date" value={startDate || ''} disabled={!canFilter}
                                min={dateRestriction?.startDate || undefined}
                                max={endDate || dateRestriction?.endDate || undefined}
                                onChange={(e) => { setStartDate(clampDateValue(e.target.value, dateRestriction)); setPreset('custom'); }} />
                            </div>
                            <span className="rp-date-custom-arrow">
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
                            </span>
                            <div className="rp-date-custom-field">
                              <label>To</label>
                              <input type="date" value={endDate || ''} disabled={!canFilter}
                                min={startDate || dateRestriction?.startDate || undefined}
                                max={dateRestriction?.endDate || undefined}
                                onChange={(e) => { setEndDate(clampDateValue(e.target.value, dateRestriction)); setPreset('custom'); }} />
                            </div>
                          </div>
                          <div className="rp-date-custom-actions">
                            <button type="button" className="rp-btn rp-btn--primary rp-btn--sm" disabled={!startDate || !endDate}
                              onClick={() => setDatePickerOpen(false)} title="Closes this picker — click Apply Filter below to run the report">
                              Done
                            </button>
                            <button type="button" className="rp-btn rp-btn--ghost rp-btn--sm"
                              onClick={() => setDatePickerOpen(false)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="rp-filter-divider" />

            {/* ── Step 2: Common Filters ── */}
            <div className="rp-filter-section">
              <div className="rp-filter-section-title">
                <span className="rp-step-num">2</span> Common Filters
                {catalogBusy && <span className="rp-trailing-note"> &mdash; Loading&hellip;</span>}
              </div>
              {showNoDomainsNote ? (
                <NoDomainsAssignedNote />
              ) : (
                <>
                  <div className="rp-filter-grid">
                    {!filterVisibility.isScopedUser && (
                      <div className="rp-filter-field">
                        <label><FilterFieldIcon name="countries" />Country</label>
                        <FilterHint label="Country" />
                        <MultiSelect options={countryMultiOptions} value={country} onChange={setCountry}
                          placeholder="All countries" disabled={!canFilter} loading={countryLoading} selectAllLabel="Select All Countries" />
                      </div>
                    )}
                    {filterVisibility.showDomain && (
                      <div className="rp-filter-field">
                        <label><FilterFieldIcon name="domain" />Domain name</label>
                        <FilterHint label="Domain name" />
                        <MultiSelect options={domainRootOptions} value={domain} onChange={handleDomainChange}
                          placeholder="All domains" disabled={!canFilter} loading={catalogBusy} />
                      </div>
                    )}
                    {filterVisibility.showSite && (
                      <div className="rp-filter-field">
                        <label><FilterFieldIcon name="sites" />Site (URL)</label>
                        <FilterHint label="Site (URL)" />
                        <MultiSelect options={siteOptions} value={site} onChange={handleSiteChange}
                          placeholder="All sites" disabled={!canFilter} loading={catalogBusy} />
                      </div>
                    )}
                  </div>
                  {(domain?.length > 0 || site?.length > 0) && (
                    <p className="rp-filter-note">
                      Selecting Domain or Site automatically adds a matching column to the report below.
                    </p>
                  )}
                  {(filterVisibility.showAdUnit || filterVisibility.showApp) && (
                    <div className="rp-more-filters">
                      <button
                        type="button"
                        className="rp-more-filters-toggle"
                        onClick={() => setMoreFiltersOpen((v) => !v)}
                        aria-expanded={moreFiltersOpen}
                      >
                        <svg className={`rp-builder-toggle-arrow${moreFiltersOpen ? ' open' : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                        More filters
                        <span className="rp-more-filters-sub">Ad Unit, App</span>
                      </button>
                      {moreFiltersOpen && (
                        <div className="rp-filter-grid rp-filter-grid--nested">
                          {filterVisibility.showAdUnit && (
                            <div className="rp-filter-field">
                              <label><FilterFieldIcon name="adunit" />Ad Unit</label>
                              <FilterHint label="Ad Unit" />
                              <MultiSelect options={adUnitOptions} value={domainName} onChange={handleAdUnitChange}
                                placeholder="All ad units" disabled={!canFilter} loading={catalogBusy} />
                            </div>
                          )}
                          {filterVisibility.showApp && (
                            <div className="rp-filter-field">
                              <label><FilterFieldIcon name="apps" />App ID</label>
                              <FilterHint label="App ID" />
                              <MultiSelect options={appOptions} value={domainId} onChange={handleAppChange}
                                placeholder="All apps" disabled={!canFilter} loading={catalogBusy} />
                            </div>
                          )}
                        </div>
                      )}
                      {moreFiltersOpen && filterVisibility.showApp && (
                        <p className="rp-filter-note">
                          Tip: for an app-only breakdown, leave Domain, Site and Ad Unit empty — combining App
                          with other inventory filters produces a broader, non app-specific view.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="rp-filter-divider" />

            {/* ── Step 3: Report Builder (Dimensions & Metrics) ── */}
            {canReportBuilder && (
              <div className="rp-builder-section">
                <button type="button" className="rp-builder-toggle" onClick={() => setBuilderOpen(v => !v)}>
                  <svg className={`rp-builder-toggle-arrow${builderOpen ? ' open' : ''}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                  Advanced: Dimensions &amp; Metrics
                  <span style={{ fontWeight: 400, fontSize: '0.75rem', color: 'var(--rp-text-muted)', marginLeft: 4 }}>
                    {reportDimensions.length} dimensions, {reportMetrics.length} metrics selected
                  </span>
                </button>
                {builderOpen && (
                  <div className="gam-report-builder-section">
                    <ReportBuilderFilters
                      dimensions={reportDimensions}
                      metrics={reportMetrics}
                      onDimensionsChange={setReportDimensions}
                      onMetricsChange={setReportMetrics}
                      disabled={!canFilter}
                    />
                  </div>
                )}
              </div>
            )}

            {/* ── Recently Used Filters ── */}
            {recentFilters.length > 0 && (
              <div className="rp-recent-filters">
                <div className="rp-filter-divider" />
                <div className="rp-filter-section-title">
                  Recent filters
                  <span className="rp-trailing-note"> — your last few applied combinations, saved automatically</span>
                </div>
                <div className="rp-recent-row">
                  {recentFilters.map((item) => (
                    <button key={item.id} type="button" className="rp-recent-pill" onClick={() => {
                      const snapshot = applyRecentFilter(item.snapshot);
                      if (snapshot.startDate) setStartDate(snapshot.startDate);
                      if (snapshot.endDate) setEndDate(snapshot.endDate);
                      if (snapshot.preset) setPreset(snapshot.preset);
                      if (snapshot.country) setCountry(normalizeCountry(snapshot.country));
                      if (snapshot.domain) setDomain(snapshot.domain);
                      if (snapshot.site) setSite(snapshot.site);
                      if (snapshot.domainName) setDomainName(snapshot.domainName);
                      if (snapshot.domainId) setDomainId(snapshot.domainId);
                      if (snapshot.reportDimensions) setReportDimensions(snapshot.reportDimensions);
                      if (snapshot.reportMetrics) setReportMetrics(snapshot.reportMetrics);
                      if (snapshot.reportSettings) setReportSettings(snapshot.reportSettings);
                      setApplied({ ...applied, ...snapshot, startDate: snapshot.startDate || startDate, endDate: snapshot.endDate || endDate });
                      setHasApplied(true);
                    }}>{item.label}</button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Applied Filter Chips ── */}
        {allAppliedChips.length > 0 && (
          <FilterChips
            chips={allAppliedChips}
            expanded={chipsExpanded}
            onToggleExpand={toggleChipsExpanded}
            onAddFilter={canFilter ? handleAddFilter : undefined}
            onRemove={canFilter ? handleRemoveChip : undefined}
            onClearAll={canFilter ? reset : undefined}
            title="Active filters"
          />
        )}

        {/* ── Bottom Action Bar — export + reset, kept near the results ── */}
        {filtersOpen && (
          <div className="rp-filter-actions-bar">
            <div className="rp-filter-actions-right">
              {canDownload && reportReady && (
                <>
                  <button type="button" className="rp-btn rp-btn--sm" onClick={downloadCSV} disabled={!displayRows.length}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    CSV
                  </button>
                  <button type="button" className="rp-btn rp-btn--sm" onClick={downloadXls} disabled={!displayRows.length}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    Excel
                  </button>
                </>
              )}
              <button type="button" className="rp-btn rp-btn--ghost rp-btn--danger rp-btn--sm" onClick={reset} disabled={!canFilter}>Reset all</button>
            </div>
          </div>
        )}
        {!canFilter && (
          <div className="rp-filters-disabled-note">
            Filters are disabled for your account.
          </div>
        )}
      </div>

      {/* ── Loading Indicator ── */}
      {loading && hasApplied && (
        <div className="rp-loading-bar"><div className="rp-loading-bar-inner" /></div>
      )}

      {/* ── Slow / Building Banner ── */}
      {((loading && slowLoad) || showBuildingBanner) && (
        <div className="rp-banner rp-banner--info" role="status">
          <span className="rp-banner-icon">&#9203;</span>
          <div className="rp-banner-body">
            <div className="rp-banner-title">
              {showBuildingBanner ? 'Report is being prepared' : 'Taking longer than usual'}
            </div>
            {showBuildingBanner
              ? 'The report is being generated in the background. Results will appear automatically.'
              : 'The report query is taking longer than expected. Please wait a moment.'}
          </div>
        </div>
      )}

      {/* ── Error ── */}
      {error && (
        <div className="rp-banner rp-banner--error" role="alert">
          <span className="rp-banner-icon">&#9888;</span>
          <div className="rp-banner-body">
            <div className="rp-banner-title">Could not load report</div>
            {error}
            <div className="rp-banner-actions">
              <button type="button" className="rp-btn rp-btn--sm" onClick={() => load()}>Retry</button>
            </div>
          </div>
        </div>
      )}

      {/* ── KPI Summary Cards ── */}
      {showSummaryCards && (
        <>
          <div className="rp-kpi-row">
            {vis.revenue !== false && (
              <div className={`rp-kpi-card rp-kpi-card--blue${summaryLoading ? ' loading' : ''}`}>
                <div className="rp-kpi-card-top">
                  <span className="rp-kpi-icon-badge">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                  </span>
                  <span className="rp-kpi-label">Total Revenue</span>
                </div>
                <span className="rp-kpi-value">{summaryLoading ? <span className="rp-kpi-skeleton" /> : <CountUp>{money(summary.totalRevenue, currency)}</CountUp>}</span>
                <span className="rp-kpi-hint">Sum of all ad revenue in the selected period</span>
              </div>
            )}
            <div className={`rp-kpi-card rp-kpi-card--violet${summaryLoading ? ' loading' : ''}`}>
              <div className="rp-kpi-card-top">
                <span className="rp-kpi-icon-badge">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
                </span>
                <span className="rp-kpi-label">Domains &amp; Apps</span>
              </div>
              <span className="rp-kpi-value">{summaryLoading ? <span className="rp-kpi-skeleton" /> : <CountUp>{num(summary.totalDomains)}</CountUp>}</span>
              <span className="rp-kpi-hint">Number of unique websites and apps with data</span>
            </div>
            <div className={`rp-kpi-card rp-kpi-card--amber${summaryLoading ? ' loading' : ''}`}>
              <div className="rp-kpi-card-top">
                <span className="rp-kpi-icon-badge">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                </span>
                <span className="rp-kpi-label">Records</span>
              </div>
              <span className="rp-kpi-value">{summaryLoading ? <span className="rp-kpi-skeleton" /> : <CountUp>{num(summary.offeredRecords)}</CountUp>}</span>
              <span className="rp-kpi-hint">Total data rows returned by the report</span>
            </div>
            {summary.impressions > 0 && (
              <div className={`rp-kpi-card rp-kpi-card--green${summaryLoading ? ' loading' : ''}`}>
                <div className="rp-kpi-card-top">
                  <span className="rp-kpi-icon-badge">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                  </span>
                  <span className="rp-kpi-label">Impressions</span>
                </div>
                <span className="rp-kpi-value">{summaryLoading ? <span className="rp-kpi-skeleton" /> : <CountUp>{num(summary.impressions)}</CountUp>}</span>
                <span className="rp-kpi-hint">Total number of ad impressions served</span>
              </div>
            )}
          </div>
          <div className="rp-kpi-status">
            <span className="rp-live-dot" />
            <span className="rp-kpi-status-label">
              {data?.isMock ? 'Mock data' : 'Live data'}
              {lastUpdated ? ` · Updated ${lastUpdated}` : ''}
            </span>
          </div>
        </>
      )}

      {/* ── Partial Compatibility Warning ── */}
      {showPartialCompatWarning && (
        <div className="rp-banner rp-banner--warning" role="status">
          <span className="rp-banner-icon">&#9432;</span>
          <div className="rp-banner-body">
            <div className="rp-banner-title">Showing compatible data</div>
            {Array.isArray(data?.reportWarningSubstitutions) && data.reportWarningSubstitutions.length
              ? 'Some metrics were mapped to the closest available totals for this dimension combination.'
              : 'Some dimensions or metrics cannot be combined in one report. The results show the compatible subset.'}
            {canFilter && skippedChips.some((c) => !String(c).includes('→')) && (
              <div className="rp-banner-actions">
                <button type="button" className="rp-btn rp-btn--sm" onClick={clearIncompatibleReporting}>Remove incompatible</button>
              </div>
            )}
            <div className="rp-banner-chips">
              {skippedChips.map((name) => <span key={name} className="rp-banner-chip">{name}</span>)}
            </div>
          </div>
        </div>
      )}

      {/* ── No Report Data ── */}
      {showNoReportCard && (
        <div className="rp-banner rp-banner--warning" role="status">
          <span className="rp-banner-icon">&#9432;</span>
          <div className="rp-banner-body">
            <div className="rp-banner-title">{isEmptyResult ? 'No data for these filters' : 'No report data found'}</div>
            {isEmptyResult
              ? 'This filter combination returned no records. Try a wider date range or fewer filters.'
              : 'The selected dimensions are not supported in this combination. Remove or adjust your selection.'}
            <div className="rp-banner-actions">
              {canFilter && (
                <>
                  {isEmptyResult ? (
                    <button type="button" className="rp-btn rp-btn--sm" onClick={() => load()}>Run again</button>
                  ) : (
                    <button type="button" className="rp-btn rp-btn--sm" onClick={clearIncompatibleReporting}>Remove incompatible</button>
                  )}
                  <button type="button" className="rp-btn rp-btn--ghost rp-btn--sm" onClick={reset}>Reset all</button>
                </>
              )}
            </div>
            {!isEmptyResult && unavailableChips.length > 0 && (
              <div className="rp-banner-chips">
                {unavailableChips.map((name) => <span key={name} className="rp-banner-chip">{name}</span>)}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Segment Filter Bar ── */}
      {reportReady && (loading || hasReportData) && segmentFilter && (
        <div className="rp-segment-bar" role="status">
          <span className="rp-segment-bar-text">
            Filtered: {dimensionLabel(segmentFilter.dimensionId)} = {segmentFilter.value}
            {displayRows.length !== tableRows.length
              ? ` · ${displayRows.length.toLocaleString()} of ${tableRows.length.toLocaleString()} rows`
              : ''}
          </span>
          <button type="button" className="rp-btn rp-btn--sm rp-btn--ghost" onClick={() => setSegmentFilter(null)}>Clear</button>
        </div>
      )}

      {/* ── Auto Charts — shown above the table so clicking a chart segment visibly
           filters the table below it, rather than updating something above the click ── */}
      {reportReady && hasReportData && (
        <div className="rp-charts-section">
          <ReportAutoCharts
            rows={tableRows}
            trend={data?.trend || progData?.trend || []}
            dimensions={tableConfig.dimensions}
            metrics={tableConfig.metrics}
            visibility={vis}
            currency={currency}
            startDate={applied.startDate}
            endDate={applied.endDate}
            mode={tableConfig.mode}
            isNarrow={isNarrow}
            onSegmentClick={handleChartSegmentClick}
            activeSegment={segmentFilter}
          />
        </div>
      )}

      {/* ── Report Data Table ── */}
      {reportReady && (loading || hasReportData) && (
        <div className="rp-table-section">
          <DynamicReportTable
            title={tableConfig.mode === 'programmatic' ? 'Programmatic Channel Report' : 'Report Data'}
            rows={displayRows}
            dimensions={tableConfig.dimensions}
            metrics={tableConfig.metrics}
            visibility={vis}
            currency={currency}
            loading={loading}
            search={search}
            onSearchChange={setSearch}
            onPageReset={() => setPage(1)}
            searchPlaceholder={
              tableConfig.mode === 'programmatic'
                ? 'Search programmatic channel…'
                : 'Search date, domain, site, ad unit…'
            }
            page={page}
            pageSize={isNarrow ? 12 : PAGE_SIZE}
            onPageChange={setPage}
            pagination={data?.pagination || progData?.pagination || null}
            showTotals={reportReady && displayRows.length > 0}
            className="reporting-table"
            density={tableDensity}
            headerExtra={(
              <div className="rp-table-tools">
                <div className="rp-density-group" role="group" aria-label="Table density">
                  <button type="button" className={`rp-density-btn${tableDensity === 'compact' ? ' active' : ''}`} onClick={() => setTableDensity('compact')}>Compact</button>
                  <button type="button" className={`rp-density-btn${tableDensity === 'comfortable' ? ' active' : ''}`} onClick={() => setTableDensity('comfortable')}>Comfortable</button>
                </div>
                {applied.startDate && applied.endDate && (
                  <span className="rp-date-range-label">{applied.startDate} &rarr; {applied.endDate}</span>
                )}
              </div>
            )}
            noReportMessage="Select at least one metric to run a report"
            emptyMessage={segmentFilter ? 'No rows match this chart segment' : 'No data available for the selected filters'}
            onReset={canFilter ? reset : undefined}
            emptyActions={canFilter ? (
              <>
                <button type="button" className="rp-btn rp-btn--sm" onClick={() => applyPreset('yesterday')}>Try yesterday</button>
                <button type="button" className="rp-btn rp-btn--sm rp-btn--ghost" onClick={() => applyPreset('last7')}>Try last 7 days</button>
                {segmentFilter && (
                  <button type="button" className="rp-btn rp-btn--sm rp-btn--ghost" onClick={() => setSegmentFilter(null)}>Clear chart filter</button>
                )}
              </>
            ) : null}
            columnStorageKey="reporting-table"
            canDownload={canDownload}
            exportName={`report_${applied.startDate || 'start'}_${applied.endDate || 'end'}`}
            onExportAll={fetchAllRowsForExport}
          />
        </div>
      )}

      {/* ── Welcome State (before first apply) ── */}
      {!hasApplied && !loading && (
        <div className="rp-welcome">
          <div className="rp-welcome-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.3 }}><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>
          </div>
          <div className="rp-welcome-title">Build your first report</div>
          <div className="rp-welcome-desc">
            Select a date range, choose your filters, then click Apply Filter to generate a detailed report with charts and data tables.
          </div>
          <div className="rp-welcome-steps">
            <div className="rp-welcome-step">
              <div className="rp-welcome-step-num">1</div>
              <div className="rp-welcome-step-text">Pick a date range</div>
            </div>
            <div className="rp-welcome-step">
              <div className="rp-welcome-step-num">2</div>
              <div className="rp-welcome-step-text">Choose filters and dimensions</div>
            </div>
            <div className="rp-welcome-step">
              <div className="rp-welcome-step-num">3</div>
              <div className="rp-welcome-step-text">Click Apply Filter</div>
            </div>
          </div>
        </div>
      )}

      {/* ── Mobile FAB ── */}
      {canFilter && (
        <div className="rp-fab">
          <button type="button" className="rp-fab-btn" onClick={applyFilter} disabled={!canRunReport}>
            Apply Filter
          </button>
        </div>
      )}
    </div>
  );
}

const TZ_REASON = {
  unsupported_report: 'Other timezones apply to reports by date, domain, site or app with revenue, impressions and clicks. This report uses other fields',
  hourly_behind: 'the newest hours are still being fetched',
  no_hourly_data: 'hourly data is not available yet',
  before_hourly_data: 'hourly data does not reach back to these dates',
};

/** Says which timezone the report's days are in, and why the chosen one was not used when it could not be. */
function TimezoneNote({ info }) {
  if (!info?.tz) return null;
  if (info.applied === false) {
    return (
      <p className="form-note page-restriction-note tz-report-note is-warn" role="status">
        Showing days in the network timezone ({info.networkTz}), not {info.tz}: {TZ_REASON[info.reason] || 'the selected timezone could not be applied'}.
      </p>
    );
  }
  return (
    <p className="form-note page-restriction-note tz-report-note" role="status">
      Days follow {info.tz}{info.mixed && info.hourlyFrom ? `; days before ${info.hourlyFrom} stay in the network timezone (${info.networkTz})` : ''}.
    </p>
  );
}

/** Reporting with a timezone picker; each zone remounts the report so no numbers carry over. */
export default function Reporting() {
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
      <ReportingView key={tz || (options.networkTz && options.networkTz !== APP_TIMEZONE ? options.networkTz : 'network')} />
    </>
  );
}
