import React, { useState } from 'react';
import PageHeader from '../../components/ui/PageHeader';
import '../Reporting.css'; // Google Ad Manager's own page styles (.reporting-page-v2) — shared design system
import { ProductErrorBox } from '../../components/ui/ProductLayout';
import GoogleSheetsButton from '../../components/ui/GoogleSheetsButton';
import DataFreshness from '../../components/ui/DataFreshness';
import SavePresetButton from '../../components/ui/SavePresetButton';
import ProductReportFilters, { useProductCompareState } from '../../components/ui/ProductReportFilters';
import ProductDetailTable from '../../components/ui/ProductDetailTable';
import { ADSENSE_SAMPLE } from '../../utils/productSampleData';
import { adsenseAPI } from '../../utils/api';
import { copyReportLink } from '../../utils/report/reportShare';
import { SAVED_FILTERS_PAGES } from '../../utils/savedFilters';
import { PRESET_PAGES } from '../../utils/reportPresets';
import { showToast } from '../../hooks/useToast';
import { usePermissions } from '../../hooks/usePermissions';
import { useAuth } from '../../store/useAuth';
import usePublisherReport from '../../hooks/usePublisherReport';

const DIM_OPTIONS = [
  { value: 'date', label: 'Date' },
  { value: 'ad_unit', label: 'Ad unit' },
  { value: 'site', label: 'Site' },
  { value: 'country', label: 'Country' },
  { value: 'platform', label: 'Platform' },
];

export default function AdSenseReporting() {
  const { user } = useAuth();
  const { visibility } = usePermissions();
  const compare = useProductCompareState(user?.id);
  const [tableDim, setTableDim] = useState('ad_unit');
  const report = usePublisherReport(adsenseAPI, {
    product: 'adsense',
    canUseFilters: visibility.filters !== false,
    defaultBreakdownDim: 'site',
    defaultTableDim: tableDim,
    compareMode: compare.compareMode,
    compareStart: compare.compareStart,
    compareEnd: compare.compareEnd,
  });

  const useSample = report.isSample;
  const currency = report.overview?.currency || 'USD';
  const canFilter = visibility.filters !== false;
  const lastSyncAt = report.freshness?.lastSyncAt;

  const sampleRows = ADSENSE_SAMPLE.tableRows.map((r) => ({
    name: `${r.site} · ${r.adUnit}`,
    impressions: r.impressions,
    page_views: r.pageViews,
    clicks: r.clicks,
    earnings: r.earnings,
    rpm: r.rpm,
    ctr: r.ctr,
  }));

  const handleCopyLink = async () => {
    await copyReportLink(report.getSharePayload());
    showToast({ message: 'Link copied — opens this exact report' });
  };

  return (
    <div className="page reporting-page reporting-page-v2 product-page product-page--adsense">
      <PageHeader
        title="AdSense Reporting"
        subtitle="Break earnings down by site, country or platform. Choose a breakdown, then press Apply Filter."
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
              page={PRESET_PAGES.adsenseReporting}
              userId={user?.id}
              getSnapshot={report.getPresetSnapshot}
              disabled={!canFilter}
              variant="primary"
            />
          </>
        )}
        
      </PageHeader>
      <DataFreshness lastSyncAt={lastSyncAt} productLabel="AdSense" className="dash-freshness" />

      <ProductErrorBox message={report.error} />

      <ProductReportFilters
        product="adsense"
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
        savedPage={SAVED_FILTERS_PAGES.adsenseReporting}
        presetPage={PRESET_PAGES.adsenseReporting}
        getSavedFilterSnapshot={report.getSavedFilterSnapshot}
        getPresetSnapshot={report.getPresetSnapshot}
        getSharePayload={report.getSharePayload}
        onApplySavedFilter={report.applySavedSnapshot}
        onApplyRecentFilter={report.applyRecentSnapshot}
      />

      <div className="rp-filter-panel" style={{ marginBottom: 14 }}>
        <div className="rp-filter-body">
          <div className="rp-filter-section">
            <div className="rp-filter-section-title">Breakdown</div>
            <div className="rp-filter-grid">
              <div className="rp-filter-field">
          <label htmlFor="adsense-dim">Show results broken down by</label>
          <select
            id="adsense-dim"
            value={tableDim}
            onChange={(e) => setTableDim(e.target.value)}
            disabled={report.loading}
          >
            {DIM_OPTIONS.map((o) => (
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
        title={DIM_OPTIONS.find((o) => o.value === tableDim)?.label || 'Detail'}
        product="adsense"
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
