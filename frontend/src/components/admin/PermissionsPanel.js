import React, { useMemo } from 'react';
import { PERMISSION_SECTIONS } from '../../utils/permissions';
import {
  buildAdminSitePickerOptions,
  buildAdminAppPickerOptions,
  buildAdminAdUnitPickerOptions,
} from '../../utils/catalogOptions';
import DomainSelector from '../ui/DomainSelector';
import { adminQuickDateRange } from '../../utils/dateRestriction';

const ADMIN_QUICK_DAY_LIMITS = [1, 7, 30, 90, 365];

/**
 * Grouped permission toggles for admin user assignment.
 */
export default function PermissionsPanel({
  flags,
  onFlagChange,
  allowedDomains,
  onDomainsChange,
  allowedSites = [],
  onSitesChange,
  allowedAppIds = [],
  onAppIdsChange,
  allowedAdUnits = [],
  onAdUnitsChange,
  allowedAdsAccountIds = [],
  onAdsAccountsChange,
  dateRestrictionStart = '',
  dateRestrictionEnd = '',
  onDateRestrictionChange,
  domains = [],
  domainsLoading = false,
  catalogLoading = false,
  catalogRows = [],
  catalogLists = {},
  adsAccountOptions = [],
  adsAccountsLoading = false,
  showDateRange = true,
  scopeFilter = '',
}) {
  const siteOptions = useMemo(
    () => buildAdminSitePickerOptions({
      catalogRows,
      siteHosts: catalogLists.siteHosts || [],
      assignedSites: allowedSites,
    }),
    [catalogRows, catalogLists, allowedSites]
  );
  const appIdOptions = useMemo(
    () => buildAdminAppPickerOptions({
      catalogRows,
      appIds: catalogLists.appIds || [],
      assignedAppIds: allowedAppIds,
    }),
    [catalogRows, catalogLists, allowedAppIds]
  );
  const adUnitOptions = useMemo(
    () => buildAdminAdUnitPickerOptions({
      catalogRows,
      adUnitsByHost: catalogLists.adUnitsByHost || {},
      assignedAdUnits: allowedAdUnits,
    }),
    [catalogRows, catalogLists, allowedAdUnits]
  );
  const pickerLoading = domainsLoading || catalogLoading;

  /** Collapsed-by-default wrapper for a "Data scope — …" picker field. */
  const ScopeSection = ({ title, note, selectedCount = 0, children }) => (
    scopeFilter && (scopeFilter === 'none' || !title.includes(scopeFilter)) ? null : <details className="admin-collapse">
      <summary className="admin-collapse-summary">
        <span className="admin-collapse-summary-main">
          <span className="admin-collapse-chevron" aria-hidden>▸</span>
          <span className="admin-collapse-title ui-field-label">{title}</span>
        </span>
        {selectedCount > 0 && (
          <span className="admin-collapse-badge">{selectedCount} selected</span>
        )}
      </summary>
      <div className="admin-collapse-body">
        <p className="form-note">{note}</p>
        {children}
      </div>
    </details>
  );

  const SECTION_HELP = {
    'Page access': 'Which pages this user can open.',
    Actions: 'What this user is allowed to do.',
    'Metrics & reports': 'Which numbers this user can see in reports.',
  };

  const renderSection = (title, items) => {
    const onCount = items.filter((item) => flags[item.key] !== false).length;
    const setAll = (value) => items.forEach((item) => {
      if ((flags[item.key] !== false) !== value) onFlagChange(item.key, value);
    });
    return (
      <div className="ui-field perm-section">
        <div className="perm-section-head">
          <div className="perm-section-titles">
            <span className="ui-field-label perm-section-title">{title}</span>
            {SECTION_HELP[title] ? <span className="perm-section-help">{SECTION_HELP[title]}</span> : null}
          </div>
          <div className="perm-section-tools">
            <span className="perm-section-count">{onCount} of {items.length} on</span>
            <button type="button" className="link-action perm-tool" onClick={() => setAll(true)} disabled={onCount === items.length}>All</button>
            <button type="button" className="link-action perm-tool" onClick={() => setAll(false)} disabled={onCount === 0}>None</button>
          </div>
        </div>
        <div className="perm-toggles">
          {items.map((item) => {
            const on = flags[item.key] !== false;
            return (
              <label key={item.key} className={`perm-toggle${on ? ' is-on' : ''}`} title={item.hint || ''}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => onFlagChange(item.key, e.target.checked)}
                />
                <span className="perm-toggle-text">
                  <span className="perm-toggle-label">{item.label}</span>
                  {item.hint ? <span className="perm-toggle-hint">{item.hint}</span> : null}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="permissions-panel">
      {renderSection('Page access', PERMISSION_SECTIONS.pages)}
      {renderSection('Actions', PERMISSION_SECTIONS.actions)}
      {renderSection('Metrics & reports', PERMISSION_SECTIONS.metrics)}

      <ScopeSection
        title="Data scope — assigned domain names"
        note="Domain-level data access. Does not auto-assign sites — pick sites separately if needed."
        selectedCount={allowedDomains.length}
      >
        <DomainSelector
          domains={domains}
          selected={allowedDomains}
          onChange={onDomainsChange}
          loading={domainsLoading}
          selectAllLabel="Select All Domains"
        />
      </ScopeSection>

      <ScopeSection
        title="Data scope — assigned sites (optional)"
        note="Restrict to specific site URLs. Independent of domain selection — pick any sites from the full list."
        selectedCount={allowedSites.length}
      >
        <DomainSelector
          domains={siteOptions}
          selected={allowedSites}
          onChange={onSitesChange}
          loading={pickerLoading}
          selectAllLabel="Select All Sites"
          searchPlaceholder="Search site…"
          emptyLabel="No sites found"
          itemLabel="sites"
        />
      </ScopeSection>

      <ScopeSection
        title="Data scope — assigned app IDs (optional)"
        note="Restrict to specific app IDs (package/bundle ids from GAM). Pick from the full network list."
        selectedCount={allowedAppIds.length}
      >
        <DomainSelector
          domains={appIdOptions}
          selected={allowedAppIds}
          onChange={onAppIdsChange}
          loading={pickerLoading}
          selectAllLabel="Select All App IDs"
          searchPlaceholder="Search app ID…"
          emptyLabel="No app IDs found"
          itemLabel="app IDs"
        />
      </ScopeSection>

      {onAdUnitsChange ? (
        <ScopeSection
          title="Data scope — assigned ad units (optional)"
          note="Restrict to specific ad units. With no domains/sites/apps assigned, only these ad units are visible; with them assigned, the user sees just these ad units inside that inventory."
          selectedCount={allowedAdUnits.length}
        >
          <DomainSelector
            domains={adUnitOptions}
            selected={allowedAdUnits}
            onChange={onAdUnitsChange}
            loading={pickerLoading}
            selectAllLabel="Select All Ad Units"
            searchPlaceholder="Search ad unit…"
            emptyLabel="No ad units found"
            itemLabel="ad units"
          />
        </ScopeSection>
      ) : null}

      <ScopeSection
        title="Data scope — assigned Google Ads accounts"
        note="Pick which Ads client accounts this user can see in ROI. Leave empty for no Ads account access."
        selectedCount={allowedAdsAccountIds.length}
      >
        <DomainSelector
          domains={adsAccountOptions}
          selected={allowedAdsAccountIds}
          onChange={onAdsAccountsChange}
          loading={adsAccountsLoading}
          selectAllLabel="Select All Ads Accounts"
          searchPlaceholder="Search Ads account…"
          emptyLabel="No Ads accounts found — add them under Google Ads accounts"
          itemLabel="accounts"
        />
      </ScopeSection>

      {showDateRange ? (
        <DateRestrictionField
          start={dateRestrictionStart}
          end={dateRestrictionEnd}
          onChange={onDateRestrictionChange}
        />
      ) : null}
    </div>
  );
}

/** "Allowed date range" picker. The user form shows it last, after the AdMob and AdSense scopes. */
export function DateRestrictionField({ start = '', end = '', onChange }) {
  const hasRange = Boolean(start || end);
  return (
    <details className="admin-collapse date-restriction-field">
      <summary className="admin-collapse-summary">
        <span className="admin-collapse-summary-main">
          <span className="admin-collapse-chevron" aria-hidden>▸</span>
          <span className="admin-collapse-title ui-field-label">Allowed date range (optional)</span>
        </span>
        {hasRange && (
          <span className="admin-collapse-summary-actions">
            <span className="admin-collapse-badge">{start || '…'} – {end || '…'}</span>
            <button
              type="button"
              className="link-action"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); onChange('', ''); }}
            >
              Clear
            </button>
          </span>
        )}
      </summary>
      <div className="admin-collapse-body">
        <p className="form-note">
          User can only filter report data inside this window — from 1 day to any range you pick. Leave empty for no limit.
        </p>

        <div className="date-restriction-card">
          <span className="date-restriction-subhead">Quick presets</span>
          <div className="preset-pills">
            {ADMIN_QUICK_DAY_LIMITS.map((n) => (
              <button
                key={n}
                type="button"
                className="preset-pill"
                onClick={() => {
                  const r = adminQuickDateRange(n);
                  onChange(r.start, r.end);
                }}
              >
                Last {n} day{n > 1 ? 's' : ''}
              </button>
            ))}
          </div>

          <span className="date-restriction-subhead date-restriction-subhead--custom">Or a custom range (no maximum)</span>
          <div className="date-restriction-row">
            <label className="date-restriction-col">
              <span className="date-restriction-label">From</span>
              <input
                type="date"
                className="ui-field-input"
                value={start || ''}
                max={end || undefined}
                onChange={(e) => onChange(e.target.value, end)}
              />
            </label>
            <label className="date-restriction-col">
              <span className="date-restriction-label">To</span>
              <input
                type="date"
                className="ui-field-input"
                value={end || ''}
                min={start || undefined}
                onChange={(e) => onChange(start, e.target.value)}
              />
            </label>
          </div>
        </div>
      </div>
    </details>
  );
}
