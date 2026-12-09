import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MultiSelect from './MultiSelect';
import CompareRangeBar from './CompareRangeBar';
import FilterChips from './FilterChips';
import FilterHint from './FilterHint';
import SavedFiltersBar from './SavedFiltersBar';
import OnboardingGuide from './OnboardingGuide';
import { FilterFieldIcon } from './Icon';
import { DATE_PRESETS } from '../../utils/gamReportCatalog';
import { presetRange } from '../../utils/datetime';
import { previousPeriodRange } from '../../utils/periodCompare';
import { loadComparePrefs, saveComparePrefs } from '../../utils/dashCharts';
import { isCustomRangeIncomplete } from '../../utils/dateRestriction';
import { isAllSelection } from '../../utils/inventorySelection';
import { copyReportLink } from '../../utils/report/reportShare';
import {
  getRecentFilters,
  saveRecentFilter,
  applyRecentFilter,
  removeRecentFilter,
} from '../../utils/recentFilters';
import { showToast } from '../../hooks/useToast';
import { useMedia } from '../../hooks/useMedia';
import { useReportHotkeys } from '../../hooks/useReportHotkeys';
import { publisherDimKeys, ADMOB_EXTRA_DIM_KEYS } from '../../hooks/usePublisherReport';

const ADMOB_CORE_FIELDS = [
  { key: 'apps', label: 'Apps', icon: 'apps', placeholder: 'Select apps' },
  { key: 'formats', label: 'Formats', icon: 'adunit', placeholder: 'Select formats' },
  { key: 'countries', label: 'Countries', icon: 'domain', placeholder: 'Select countries' },
  { key: 'platforms', label: 'Platforms', icon: 'sites', placeholder: 'Select platforms' },
];

const ADMOB_EXTRA_FIELDS = [
  { key: 'adUnits', label: 'Ad units', icon: 'adunit', placeholder: 'Select ad units' },
  { key: 'adSources', label: 'Ad sources', icon: 'apps', placeholder: 'Select ad sources' },
  { key: 'adSourceInstances', label: 'Ad source instances', icon: 'adunit', placeholder: 'Select instances' },
  { key: 'mediationGroups', label: 'Mediation groups', icon: 'domain', placeholder: 'Select mediation groups' },
];

const ADSENSE_FIELDS = [
  { key: 'sites', label: 'Sites', icon: 'sites', placeholder: 'Select sites' },
  { key: 'countries', label: 'Countries', icon: 'domain', placeholder: 'Select countries' },
  { key: 'platforms', label: 'Platforms', icon: 'apps', placeholder: 'Select platforms' },
];

function fieldsWithValues(extraFields, applied) {
  return extraFields
    .filter((f) => {
      const vals = applied?.[f.key];
      return Array.isArray(vals) && vals.length && !isAllSelection(vals);
    })
    .map((f) => f.key);
}

function cloneFilters(src = {}) {
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}

function buildChips(fields, applied, options, range) {
  const chips = [];
  if (range?.startDate && range?.endDate) {
    chips.push({
      id: 'date-range',
      field: 'date',
      value: null,
      category: 'Date',
      label: `${range.startDate} → ${range.endDate}`,
      removable: false,
    });
  }
  for (const f of fields) {
    const vals = applied[f.key];
    if (!vals?.length || isAllSelection(vals)) continue;
    const optList = options[f.key] || [];
    const labelFor = (id) => optList.find((o) => o.value === id)?.label || id;
    vals.forEach((id) => {
      chips.push({
        id: `${f.key}:${id}`,
        field: f.key,
        value: id,
        category: f.label,
        label: labelFor(id),
        removable: true,
      });
    });
  }
  return chips;
}

function scopedRecent(list, product) {
  return (list || []).filter((item) => (item?.snapshot?.scope || item?.snapshot?.product) === product);
}

/**
 * GAM Dashboard filter card: compare bar, date toolbar, presets, chips, inventory grid.
 */
export default function ProductReportFilters({
  product = 'admob',
  range,
  onRangeChange,
  filters = {},
  filterOptions = {},
  onFilterChange,
  onFiltersApply,
  onClear,
  canUseFilters = true,
  disabled = false,
  datePreset = 'last7',
  onDatePresetChange,
  compareMode = 'prior',
  onCompareModeChange,
  compareStart = '',
  compareEnd = '',
  onCompareStart,
  onCompareEnd,
  showCompare = true,
  onApply,
  userId,
  savedPage,
  getSavedFilterSnapshot,
  getSharePayload,
  onApplySavedFilter,
  onApplyRecentFilter,
  timeZone = null,
  /** AdMob Reporting: allow adding ad unit / ad source / mediation filters. */
  enableExtraFilters = false,
  /** Domain users: only these filter keys are shown (null = no restriction). */
  allowedFilterKeys = null,
}) {
  const allowKey = useCallback(
    (f) => !allowedFilterKeys || allowedFilterKeys.includes(f.key),
    [allowedFilterKeys]
  );
  const coreFields = useMemo(
    () => (product === 'adsense' ? ADSENSE_FIELDS : ADMOB_CORE_FIELDS).filter(allowKey),
    [product, allowKey]
  );
  const extraFields = useMemo(
    () => (product === 'admob' && enableExtraFilters ? ADMOB_EXTRA_FIELDS : []).filter(allowKey),
    [product, enableExtraFilters, allowKey]
  );
  const dimKeyList = useMemo(
    () => publisherDimKeys(product, { includeExtra: enableExtraFilters }),
    [product, enableExtraFilters]
  );
  const isNarrow = useMedia('(max-width: 768px)');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(() => !isNarrow);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [, setBreakdownOpen] = useState(true);
  const [draftStart, setDraftStart] = useState(range?.startDate || '');
  const [draftEnd, setDraftEnd] = useState(range?.endDate || '');
  const [draftFilters, setDraftFilters] = useState(() => cloneFilters(filters));
  const [recentFilters, setRecentFilters] = useState(() => scopedRecent(getRecentFilters(userId), product));
  const [activeExtraKeys, setActiveExtraKeys] = useState(() => fieldsWithValues(extraFields, filters));
  const [extraMenuOpen, setExtraMenuOpen] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const recentMenuRef = useRef(null);
  const panelRef = useRef(null);
  const datePickerRef = useRef(null);
  const extraMenuRef = useRef(null);

  const visibleFields = useMemo(() => {
    if (!extraFields.length) return coreFields;
    const extras = extraFields.filter((f) => activeExtraKeys.includes(f.key));
    return [...coreFields, ...extras];
  }, [coreFields, extraFields, activeExtraKeys]);

  const availableExtraFields = useMemo(
    () => extraFields.filter((f) => !activeExtraKeys.includes(f.key)),
    [extraFields, activeExtraKeys]
  );

  useEffect(() => {
    setMobileFiltersOpen(!isNarrow);
  }, [isNarrow]);

  useEffect(() => {
    if (datePreset !== 'custom') {
      setDraftStart(range?.startDate || '');
      setDraftEnd(range?.endDate || '');
    }
  }, [range?.startDate, range?.endDate, datePreset]);

  useEffect(() => {
    setDraftFilters(cloneFilters(filters));
    if (extraFields.length) {
      setActiveExtraKeys((prev) => {
        const fromVals = fieldsWithValues(extraFields, filters);
        const merged = new Set([...prev, ...fromVals]);
        return extraFields.map((f) => f.key).filter((k) => merged.has(k));
      });
    }
  }, [filters, extraFields]);

  useEffect(() => {
    setRecentFilters(scopedRecent(getRecentFilters(userId), product));
  }, [userId, product]);

  useEffect(() => {
    if (!recentOpen) return undefined;
    const onDoc = (e) => {
      if (recentMenuRef.current && !recentMenuRef.current.contains(e.target)) setRecentOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [recentOpen]);

  useEffect(() => {
    if (!datePickerOpen) return undefined;
    const onDoc = (e) => {
      if (datePickerRef.current && !datePickerRef.current.contains(e.target)) setDatePickerOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [datePickerOpen]);

  useEffect(() => {
    if (!extraMenuOpen) return undefined;
    const onDoc = (e) => {
      if (extraMenuRef.current && !extraMenuRef.current.contains(e.target)) {
        setExtraMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [extraMenuOpen]);

  const presetLabel = DATE_PRESETS.find((p) => p.id === datePreset)?.label || 'Custom';
  const customIncomplete = isCustomRangeIncomplete(datePreset, draftStart, draftEnd);
  const displayStart = datePreset === 'custom' ? draftStart : (range?.startDate || '');
  const displayEnd = datePreset === 'custom' ? draftEnd : (range?.endDate || '');
  const rangeText = useMemo(() => {
    if (customIncomplete) return 'Select start & end dates';
    if (!displayStart || !displayEnd) return '…';
    return displayStart !== displayEnd ? `${displayStart} → ${displayEnd}` : displayStart;
  }, [customIncomplete, displayStart, displayEnd]);

  const appliedChips = useMemo(
    () => buildChips(visibleFields, filters, filterOptions, range),
    [visibleFields, filters, filterOptions, range]
  );

  const commitDimensionFilters = useCallback((next) => {
    const scoped = {};
    for (const key of dimKeyList) {
      scoped[key] = next?.[key] || [];
    }
    // Drop extra keys that were removed from the UI
    if (enableExtraFilters) {
      for (const key of ADMOB_EXTRA_DIM_KEYS) {
        if (!activeExtraKeys.includes(key)) scoped[key] = [];
      }
    }
    if (typeof onFiltersApply === 'function') {
      onFiltersApply(scoped);
      return;
    }
    dimKeyList.forEach((key) => onFilterChange?.(key, scoped[key] || []));
  }, [onFiltersApply, onFilterChange, dimKeyList, enableExtraFilters, activeExtraKeys]);

  const persistRecent = useCallback((nextRange, nextFilters, nextPreset) => {
    const snapshot = {
      scope: product,
      product,
      preset: nextPreset,
      startDate: nextRange?.startDate,
      endDate: nextRange?.endDate,
    };
    for (const key of dimKeyList) {
      snapshot[key] = nextFilters?.[key] || [];
    }
    setRecentFilters(scopedRecent(saveRecentFilter(snapshot, userId), product));
  }, [product, userId, dimKeyList]);

  const applyPreset = useCallback((id) => {
    onDatePresetChange?.(id);
    if (id === 'custom') {
      setDraftStart('');
      setDraftEnd('');
      setMobileFiltersOpen(true);
      setBreakdownOpen(true);
      return;
    }
    const next = presetRange(id, timeZone ? { timeZone } : {});
    setDraftStart(next.startDate);
    setDraftEnd(next.endDate);
    onRangeChange?.(next);
  }, [onDatePresetChange, onRangeChange, timeZone]);

  const applyFilter = useCallback(() => {
    if (datePreset === 'custom') {
      if (customIncomplete) return;
      onRangeChange?.({ startDate: draftStart, endDate: draftEnd });
    }
    commitDimensionFilters(draftFilters);
    const nextRange = datePreset === 'custom'
      ? { startDate: draftStart, endDate: draftEnd }
      : range;
    persistRecent(nextRange, draftFilters, datePreset);
    onApply?.();
  }, [
    datePreset, customIncomplete, draftStart, draftEnd, onRangeChange,
    commitDimensionFilters, draftFilters, onApply, persistRecent, range,
  ]);

  const resetAll = useCallback(() => {
    const next = presetRange('last7', timeZone ? { timeZone } : {});
    onDatePresetChange?.('last7');
    setDraftStart(next.startDate);
    setDraftEnd(next.endDate);
    setDraftFilters({});
    setActiveExtraKeys([]);
    setExtraMenuOpen(false);
    onRangeChange?.(next);
    onClear?.();
  }, [onDatePresetChange, onRangeChange, onClear, timeZone]);

  const handleAddFilter = useCallback(() => {
    setBreakdownOpen(true);
    setMobileFiltersOpen(true);
    window.setTimeout(() => {
      const section = document.getElementById(`${product}-inventory-filters`);
      if (!section) {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      section.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const control = section.querySelector('.ms-control:not([disabled])');
      if (control && !section.querySelector('.ms-is-open')) {
        control.focus();
        control.click();
      }
    }, isNarrow && !mobileFiltersOpen ? 120 : 0);
  }, [product, isNarrow, mobileFiltersOpen]);

  const addExtraField = useCallback((key) => {
    setActiveExtraKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    setExtraMenuOpen(false);
    setBreakdownOpen(true);
    setMobileFiltersOpen(true);
  }, []);

  const removeExtraField = useCallback((key) => {
    setActiveExtraKeys((prev) => prev.filter((k) => k !== key));
    setDraftFilters((prev) => ({ ...prev, [key]: [] }));
  }, []);

  const handleRemoveChip = useCallback((chip) => {
    if (!chip?.field || chip.field === 'date' || chip.removable === false) return;
    const current = filters[chip.field] || [];
    const nextVals = current.filter((v) => v !== chip.value);
    const next = { ...cloneFilters(filters), [chip.field]: nextVals };
    setDraftFilters(next);
    if (typeof onFiltersApply === 'function') onFiltersApply(next);
    else onFilterChange?.(chip.field, nextVals);
  }, [filters, onFilterChange, onFiltersApply]);

  const handleCompareMode = useCallback((mode) => {
    onCompareModeChange?.(mode);
    if (mode === 'custom' && (!compareStart || !compareEnd)) {
      const prior = previousPeriodRange(range?.startDate, range?.endDate);
      if (prior) {
        onCompareStart?.(prior.startDate);
        onCompareEnd?.(prior.endDate);
      }
    }
  }, [onCompareModeChange, compareStart, compareEnd, range, onCompareStart, onCompareEnd]);

  const handleCopyLink = useCallback(async () => {
    const payload = typeof getSharePayload === 'function'
      ? getSharePayload()
      : {
        preset: datePreset,
        startDate: range?.startDate,
        endDate: range?.endDate,
        ...filters,
      };
    await copyReportLink(payload);
    showToast({ message: 'Link copied — opens this exact report' });
  }, [getSharePayload, datePreset, range, filters]);

  const handleApplySaved = useCallback((snapshot) => {
    const next = {};
    for (const key of dimKeyList) {
      next[key] = Array.isArray(snapshot?.[key]) ? snapshot[key] : [];
    }
    setDraftFilters(next);
    if (extraFields.length) {
      setActiveExtraKeys(fieldsWithValues(extraFields, next));
    }
    onApplySavedFilter?.(snapshot);
    if (!onApplySavedFilter) commitDimensionFilters(next);
  }, [dimKeyList, extraFields, onApplySavedFilter, commitDimensionFilters]);

  const handleApplyRecent = useCallback((item) => {
    const snapshot = applyRecentFilter(item.snapshot);
    const next = {};
    for (const key of dimKeyList) {
      next[key] = Array.isArray(snapshot[key]) ? snapshot[key] : [];
    }
    setDraftFilters(next);
    if (extraFields.length) {
      setActiveExtraKeys(fieldsWithValues(extraFields, next));
    }
    if (snapshot.startDate && snapshot.endDate) {
      setDraftStart(snapshot.startDate);
      setDraftEnd(snapshot.endDate);
    }
    onApplyRecentFilter?.(snapshot);
    if (!onApplyRecentFilter) {
      if (snapshot.preset) onDatePresetChange?.(snapshot.preset);
      if (snapshot.startDate && snapshot.endDate) {
        onRangeChange?.({ startDate: snapshot.startDate, endDate: snapshot.endDate });
      }
      commitDimensionFilters(next);
    }
  }, [dimKeyList, extraFields, onApplyRecentFilter, onDatePresetChange, onRangeChange, commitDimensionFilters]);

  useReportHotkeys({
    enabled: canUseFilters && !disabled,
    onApply: () => {
      if (customIncomplete) return;
      applyFilter();
    },
    onReset: resetAll,
  });

  const applyDisabled = disabled || !canUseFilters || customIncomplete;
  const inventoryTitle = 'Narrow it down (optional)';
  const inventoryHint = product === 'adsense'
    ? 'Only include certain sites, countries or platforms'
    : enableExtraFilters
      ? 'Pick apps, formats, countries or platforms. Use Add more filter for ad units, sources and mediation'
      : 'Only include certain apps, formats, countries or platforms';
  const savedSnapshot = getSavedFilterSnapshot
    || (() => {
      const snap = {};
      for (const key of dimKeyList) snap[key] = draftFilters[key] || [];
      return snap;
    });

  const dateTriggerText = datePreset === 'custom'
    ? (draftStart && draftEnd
      ? (draftStart === draftEnd ? draftStart : `${draftStart}  →  ${draftEnd}`)
      : 'Select dates')
    : `${presetLabel}${displayStart && displayEnd ? ` · ${rangeText}` : ''}`;
  const filtersOpen = mobileFiltersOpen;
  const activeFilterCount = appliedChips.filter((c) => c.removable).length;

  return (
    <div className="product-filter-shell">
      {/* Same panel markup / classes as the Google Ad Manager Reporting filter panel (Reporting.css .rp-*). */}
      <div className="rp-filter-panel" ref={panelRef}>
        <button
          type="button"
          className="rp-filter-toggle"
          onClick={() => setMobileFiltersOpen((v) => !v)}
          aria-expanded={filtersOpen}
        >
          <span className="rp-filter-toggle-left">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" /></svg>
            Filters
            {activeFilterCount > 0 && <span className="rp-filter-toggle-count">{activeFilterCount}</span>}
          </span>
          <span className="rp-filter-toggle-actions">
            <svg className={`rp-filter-toggle-icon${filtersOpen ? ' open' : ''}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15" /></svg>
          </span>
        </button>

        {filtersOpen && canUseFilters && (
          <div className="rp-filter-actions-bar rp-filter-actions-bar--top">
            <div className="rp-filter-actions-left">
              <button
                type="button"
                className="rp-btn rp-btn--primary"
                onClick={applyFilter}
                disabled={applyDisabled}
                title={customIncomplete ? 'Select both start and end dates, then click Apply Filter' : ''}
              >
                Apply Filter
              </button>
              {savedPage ? (
                <SavedFiltersBar
                  page={savedPage}
                  userId={userId}
                  getSnapshot={savedSnapshot}
                  onApply={handleApplySaved}
                  canSave={canUseFilters}
                  disabled={!canUseFilters || disabled}
                />
              ) : null}
              {recentFilters.length > 0 ? (
                <div className="filter-add-more" ref={recentMenuRef}>
                  <button
                    type="button"
                    className="rp-btn rp-btn--sm"
                    onClick={() => setRecentOpen((o) => !o)}
                    disabled={disabled}
                    aria-expanded={recentOpen}
                    aria-haspopup="listbox"
                  >
                    ↺ Recent ({recentFilters.length})
                  </button>
                  {recentOpen ? (
                    <ul className="filter-add-more-menu" role="listbox">
                      {recentFilters.map((item) => (
                        <li key={item.id} style={{ display: 'flex', alignItems: 'center' }}>
                          <button
                            type="button"
                            role="option"
                            style={{ flex: 1, textAlign: 'left' }}
                            onClick={() => { handleApplyRecent(item); setRecentOpen(false); }}
                          >
                            {item.label}
                          </button>
                          <button
                            type="button"
                            aria-label="Remove from recent"
                            title="Remove"
                            style={{ flex: 'none', width: 28, textAlign: 'center' }}
                            onClick={() => setRecentFilters(scopedRecent(removeRecentFilter(item.id, userId), product))}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {filtersOpen && (
          <div className="rp-filter-body">
            <div className="rp-filter-section">
              <div className="rp-filter-section-title">
                <span className="rp-step-num">1</span> Date Range
              </div>
              <div className="rp-date-selector" ref={datePickerRef}>
                <button
                  type="button"
                  className={`rp-date-trigger${datePickerOpen ? ' open' : ''}`}
                  onClick={() => setDatePickerOpen((v) => !v)}
                  disabled={disabled || !canUseFilters}
                >
                  <svg className="rp-date-trigger-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
                  <span className="rp-date-trigger-text">{dateTriggerText}</span>
                  <svg className={`rp-date-trigger-chevron${datePickerOpen ? ' open' : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
                </button>
                {datePickerOpen && (
                  <div className="rp-date-popover">
                    <div className="rp-date-popover-presets">
                      <div className="rp-date-popover-label">Quick select</div>
                      <div className="rp-date-popover-grid">
                        {DATE_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={`rp-date-option${datePreset === p.id ? ' active' : ''}${p.id === 'custom' ? ' rp-date-option--custom' : ''}`}
                            onClick={() => {
                              applyPreset(p.id);
                              if (p.id !== 'custom') setDatePickerOpen(false);
                            }}
                            disabled={disabled || !canUseFilters}
                          >
                            {p.id !== 'custom' && (
                              <span className={`rp-date-option-radio${datePreset === p.id ? ' checked' : ''}`} />
                            )}
                            <span>{p.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                    {datePreset === 'custom' && (
                      <div className="rp-date-popover-custom">
                        <div className="rp-date-popover-label">Custom range</div>
                        <div className="rp-date-custom-row">
                          <div className="rp-date-custom-field">
                            <label htmlFor={`${product}-from`}>From</label>
                            <input
                              id={`${product}-from`}
                              type="date"
                              value={draftStart}
                              disabled={disabled || !canUseFilters}
                              max={draftEnd || undefined}
                              onChange={(e) => { setDraftStart(e.target.value); onDatePresetChange?.('custom'); }}
                            />
                          </div>
                          <span className="rp-date-custom-arrow">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
                          </span>
                          <div className="rp-date-custom-field">
                            <label htmlFor={`${product}-to`}>To</label>
                            <input
                              id={`${product}-to`}
                              type="date"
                              value={draftEnd}
                              disabled={disabled || !canUseFilters}
                              min={draftStart || undefined}
                              onChange={(e) => { setDraftEnd(e.target.value); onDatePresetChange?.('custom'); }}
                            />
                          </div>
                        </div>
                        <div className="rp-date-custom-actions">
                          <button
                            type="button"
                            className="rp-btn rp-btn--primary rp-btn--sm"
                            disabled={customIncomplete}
                            onClick={() => setDatePickerOpen(false)}
                            title="Closes this picker — click Apply Filter to run the report"
                          >
                            Done
                          </button>
                          <button type="button" className="rp-btn rp-btn--ghost rp-btn--sm" onClick={() => setDatePickerOpen(false)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="rp-filter-divider" />

            <div className="rp-filter-section" id={`${product}-inventory-filters`}>
              <div className="rp-filter-section-title">
                <span className="rp-step-num">2</span> Common Filters
              </div>
              {canUseFilters ? (
                <>
                  <div className="rp-filter-grid">
                    {visibleFields.map((f) => {
                      const isExtra = ADMOB_EXTRA_DIM_KEYS.includes(f.key);
                      return (
                        <div key={f.key} className="rp-filter-field">
                          <label>
                            <FilterFieldIcon name={f.icon} />
                            {f.label}
                            {isExtra ? (
                              <button
                                type="button"
                                className="filter-field-remove"
                                title={`Remove ${f.label} filter`}
                                aria-label={`Remove ${f.label} filter`}
                                onClick={() => removeExtraField(f.key)}
                              >
                                ×
                              </button>
                            ) : null}
                          </label>
                          <FilterHint label={f.label} />
                          <MultiSelect
                            options={filterOptions[f.key] || []}
                            value={draftFilters[f.key] || []}
                            onChange={(v) => setDraftFilters((prev) => ({ ...prev, [f.key]: v }))}
                            placeholder={f.placeholder}
                            disabled={disabled}
                            searchable
                          />
                        </div>
                      );
                    })}
                  </div>
                  <p className="rp-filter-note">{inventoryHint}.</p>
                  {enableExtraFilters && availableExtraFields.length > 0 ? (
                    <div className="filter-add-more" ref={extraMenuRef}>
                      <button
                        type="button"
                        className="rp-btn rp-btn--sm"
                        onClick={() => setExtraMenuOpen((o) => !o)}
                        disabled={disabled}
                        aria-expanded={extraMenuOpen}
                        aria-haspopup="listbox"
                      >
                        + Add more filter
                      </button>
                      {extraMenuOpen ? (
                        <ul className="filter-add-more-menu" role="listbox">
                          {availableExtraFields.map((f) => (
                            <li key={f.key}>
                              <button type="button" role="option" onClick={() => addExtraField(f.key)}>
                                {f.label}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="rp-filter-disabled-note">Filters are disabled for your account.</p>
              )}
            </div>

          </div>
        )}

        {appliedChips.length > 0 && (
          <FilterChips
            chips={appliedChips}
            expanded={chipsExpanded}
            onToggleExpand={() => setChipsExpanded((v) => !v)}
            onAddFilter={canUseFilters ? handleAddFilter : undefined}
            onRemove={canUseFilters ? handleRemoveChip : undefined}
            onClearAll={canUseFilters ? resetAll : undefined}
            title="Active filters"
          />
        )}

        {filtersOpen && (
          <div className="rp-filter-actions-bar">
            <div className="rp-filter-actions-right">
              <button
                type="button"
                className="rp-btn rp-btn--ghost rp-btn--danger rp-btn--sm"
                onClick={resetAll}
                disabled={disabled || !canUseFilters}
              >
                Reset all
              </button>
            </div>
          </div>
        )}
      </div>

      {showCompare ? (
        <CompareRangeBar
          mode={compareMode}
          onModeChange={handleCompareMode}
          customStart={compareStart}
          customEnd={compareEnd}
          onCustomStart={onCompareStart}
          onCustomEnd={onCompareEnd}
          disabled={disabled || !canUseFilters}
        />
      ) : null}

      {canUseFilters ? (
        <OnboardingGuide
          visible
          onPickDates={() => {
            setMobileFiltersOpen(true);
            setDatePickerOpen(true);
            panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          onApply={() => {
            if (!customIncomplete) applyFilter();
          }}
        />
      ) : null}
    </div>
  );
}

/** Persisted compare-mode state (mirrors GAM Dashboard prefs). */
export function useProductCompareState(userId) {
  const [compareMode, setCompareMode] = useState(() => loadComparePrefs(userId).mode || 'prior');
  const [compareStart, setCompareStart] = useState(() => loadComparePrefs(userId).startDate || '');
  const [compareEnd, setCompareEnd] = useState(() => loadComparePrefs(userId).endDate || '');

  useEffect(() => {
    const prefs = loadComparePrefs(userId);
    setCompareMode(prefs.mode || 'prior');
    setCompareStart(prefs.startDate || '');
    setCompareEnd(prefs.endDate || '');
  }, [userId]);

  useEffect(() => {
    saveComparePrefs(userId, { mode: compareMode, startDate: compareStart, endDate: compareEnd });
  }, [userId, compareMode, compareStart, compareEnd]);

  return {
    compareMode,
    setCompareMode,
    compareStart,
    setCompareStart,
    compareEnd,
    setCompareEnd,
  };
}
