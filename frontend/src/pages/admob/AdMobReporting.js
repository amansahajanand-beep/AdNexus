import React, { useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import PageHeader from '../../components/ui/PageHeader';
import '../Reporting.css'; // Google Ad Manager's own page styles (.reporting-page-v2) — shared design system
import { ProductErrorBox } from '../../components/ui/ProductLayout';
import GoogleSheetsButton from '../../components/ui/GoogleSheetsButton';
import DataFreshness from '../../components/ui/DataFreshness';
import SavePresetButton from '../../components/ui/SavePresetButton';
import ProductReportFilters, { useProductCompareState } from '../../components/ui/ProductReportFilters';
import ProductDetailTable from '../../components/ui/ProductDetailTable';
import { ADMOB_SAMPLE } from '../../utils/productSampleData';
import { admobAPI } from '../../utils/api';
import { copyReportLink } from '../../utils/report/reportShare';
import { SAVED_FILTERS_PAGES } from '../../utils/savedFilters';
import { PRESET_PAGES } from '../../utils/reportPresets';
import { showToast } from '../../hooks/useToast';
import { usePermissions } from '../../hooks/usePermissions';
import { useAuth } from '../../store/useAuth';
import usePublisherReport from '../../hooks/usePublisherReport';
import { admobAllowedFilters, admobFilterKeysForUser } from '../../utils/auth/permissions';

const DIM_OPTIONS = [
  { value: 'ad_unit', label: 'Ad unit' },
  { value: 'app', label: 'App' },
  { value: 'format', label: 'Format' },
  { value: 'country', label: 'Country' },
  { value: 'platform', label: 'Platform' },
  { value: 'ad_source', label: 'Ad source' },
  { value: 'ad_source_instance', label: 'Ad source instance' },
  { value: 'mediation_group', label: 'Mediation group' },
];

export default function AdMobReporting() {
  const { user, isAdmin } = useAuth();
  const { visibility } = usePermissions();
  const { viewAdmobAccountId } = useOutletContext() || {};
  const compare = useProductCompareState(user?.id);
  const allowedFilterKeys = useMemo(() => admobFilterKeysForUser(user), [user]);
  const dimOptions = useMemo(() => {
    if (isAdmin) return [...DIM_OPTIONS, { value: 'date', label: 'Date' }];
    const allowed = admobAllowedFilters(user);
    return [
      ...DIM_OPTIONS.filter((o) => allowed.includes(o.value)),
      { value: 'date', label: 'Date' },
    ];
  }, [isAdmin, user]);
  const [tableDim, setTableDim] = useState(() => dimOptions[0]?.value || 'date');
  const report = usePublisherReport(admobAPI, {
    product: 'admob',
    canUseFilters: visibility.filters !== false,
    defaultBreakdownDim: 'app',
    defaultTableDim: tableDim,
    compareMode: compare.compareMode,
    compareStart: compare.compareStart,
    compareEnd: compare.compareEnd,
    includeExtraFilters: true,
    accountId: isAdmin ? (viewAdmobAccountId || null) : null,
  });

  const useSample = report.isSample;
  const currency = report.overview?.currency || 'USD';
  const canFilter = visibility.filters !== false && (!allowedFilterKeys || allowedFilterKeys.length > 0);
  const lastSyncAt = report.freshness?.lastSyncAt;

  const sampleRows = ADMOB_SAMPLE.tableRows.map((r) => ({
    name: `${r.app} · ${r.adUnit}`,
    impressions: r.impressions,
    clicks: r.clicks,
    earnings: r.earnings,
    ecpm: r.ecpm,
    ctr: r.ctr,
  }));

  const handleCopyLink = async () => {
    await copyReportLink(report.getSharePayload());
    showToast({ message: 'Link copied — opens this exact report' });
  };

  return (
    <div className="page reporting-page reporting-page-v2 product-page product-page--admob">
      <PageHeader
        title="AdMob Reporting"
        subtitle={isAdmin
          ? 'Break earnings down by app, ad unit, country and more. Choose a breakdown, then press Apply Filter.'
          : 'Earnings for your assigned apps. Choose a breakdown, then press Apply Filter.'}
        summary={report.filterSummary}
      >
        <GoogleSheetsButton />
        {canFilter && (
          <>
            <button type="button" className="btn-outline-action" onClick={handleCopyLink} title="Shareable link — opens this exact report">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              Copy link
            </button>
            <SavePresetButton
              page={PRESET_PAGES.admobReporting}
              userId={user?.id}
              getSnapshot={report.getPresetSnapshot}
              disabled={!canFilter}
              variant="primary"
            />
          </>
        )}
        
      </PageHeader>
      <DataFreshness lastSyncAt={lastSyncAt} productLabel="AdMob" className="dash-freshness" />

      <ProductErrorBox message={report.error} />

      <ProductReportFilters
        product="admob"
        range={report.range}
        onRangeChange={report.setRange}
        datePreset={report.datePreset}
        onDatePresetChange={report.setDatePreset}
        filters={report.filters}
        filterOptions={report.filterOptions}
        onFilterChange={report.setFilter}
        onFiltersApply={report.applyDimensionFilters}
        onClear={report.clearFilters}
        canUseFilters={canFilter}
        disabled={report.loading}
        compareMode={compare.compareMode}
        onCompareModeChange={compare.setCompareMode}
        compareStart={compare.compareStart}
        compareEnd={compare.compareEnd}
        onCompareStart={compare.setCompareStart}
        onCompareEnd={compare.setCompareEnd}
        userId={user?.id}
        savedPage={SAVED_FILTERS_PAGES.admobReporting}
        presetPage={PRESET_PAGES.admobReporting}
        getSavedFilterSnapshot={report.getSavedFilterSnapshot}
        getPresetSnapshot={report.getPresetSnapshot}
        getSharePayload={report.getSharePayload}
        onApplySavedFilter={report.applySavedSnapshot}
        onApplyRecentFilter={report.applyRecentSnapshot}
        timeZone={report.reportingTimeZone}
        enableExtraFilters
        allowedFilterKeys={allowedFilterKeys}
      />

      <div className="rp-filter-panel" style={{ marginBottom: 14 }}>
        <div className="rp-filter-body">
          <div className="rp-filter-section">
            <div className="rp-filter-section-title">Breakdown</div>
            <div className="rp-filter-grid">
              <div className="rp-filter-field">
          <label htmlFor="admob-dim">Show results broken down by</label>
          <select
            id="admob-dim"
            value={tableDim}
            onChange={(e) => setTableDim(e.target.value)}
            disabled={report.loading}
          >
            {dimOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
            </div>
            {report.compareLabel ? (
          <p className="rp-change-note">
            Change shown {report.compareLabel}
          </p>
            ) : null}
          </div>
        </div>
      </div>

      <ProductDetailTable
        title={dimOptions.find((o) => o.value === tableDim)?.label || 'Detail'}
        product="admob"
        dim={useSample ? 'ad_unit' : tableDim}
        currency={currency}
        visibility={report.visibility}
        loading={report.loading}
        rows={useSample ? sampleRows : (report.table.rows || [])}
        emptyMessage="No data available"
      />
    </div>
  );
}
