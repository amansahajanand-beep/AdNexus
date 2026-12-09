import React, { useMemo } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import PageHeader from '../../components/ui/PageHeader';
import '../Reporting.css'; // Google Ad Manager's own page styles (.reporting-page-v2) — shared design system
import { ProductSection, ProductChartCard, ProductErrorBox } from '../../components/ui/ProductLayout';
import { formatAxisMoney } from '../../utils/charts/chartAxis';
import GoogleSheetsButton from '../../components/ui/GoogleSheetsButton';
import DataFreshness from '../../components/ui/DataFreshness';
import SavePresetButton from '../../components/ui/SavePresetButton';
import ProductKpiStrip from '../../components/ui/ProductKpiStrip';
import ProductReportFilters, { useProductCompareState } from '../../components/ui/ProductReportFilters';
import ProductDetailTable from '../../components/ui/ProductDetailTable';
import { ADMOB_SAMPLE } from '../../utils/productSampleData';
import { admobAPI } from '../../utils/api';
import { CHART_SERIES, CHART_GRID, CHART_AXIS_TICK, CHART_TOOLTIP_STYLE } from '../../utils/chartTheme';
import { copyReportLink } from '../../utils/report/reportShare';
import { SAVED_FILTERS_PAGES } from '../../utils/savedFilters';
import { PRESET_PAGES } from '../../utils/reportPresets';
import { showToast } from '../../hooks/useToast';
import { usePermissions } from '../../hooks/usePermissions';
import { useAuth } from '../../store/useAuth';
import usePublisherReport from '../../hooks/usePublisherReport';
import { admobFilterKeysForUser } from '../../utils/auth/permissions';

const ACCENT = CHART_SERIES.primary; // same chart blue as the Google Ad Manager dashboard

function money(n) {
  return `US$${(Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatTrendDate(ymd) {
  if (!ymd) return '';
  try {
    const d = new Date(`${ymd}T00:00:00`);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return ymd;
  }
}

export default function AdMobDashboard() {
  const { user, isAdmin } = useAuth();
  const { visibility } = usePermissions();
  const { viewAdmobAccountId } = useOutletContext() || {};
  const compare = useProductCompareState(user?.id);
  const report = usePublisherReport(admobAPI, {
    product: 'admob',
    canUseFilters: visibility.filters !== false,
    defaultBreakdownDim: 'app',
    defaultTableDim: 'app',
    compareMode: compare.compareMode,
    compareStart: compare.compareStart,
    compareEnd: compare.compareEnd,
    includeExtraFilters: false,
    accountId: isAdmin ? (viewAdmobAccountId || null) : null,
  });

  const useSample = report.isSample;
  const live = report.overview;
  const currency = live?.currency || 'USD';
  const accountLabel = useSample
    ? ADMOB_SAMPLE.accountLabel
    : (live?.account?.descriptiveName || live?.account?.accountId || 'AdMob account');

  const kpis = useSample ? ADMOB_SAMPLE.kpis : (live?.kpis || []);
  const trend = useMemo(() => {
    if (useSample) return ADMOB_SAMPLE.trend;
    return (live?.trend || []).map((r) => ({
      date: formatTrendDate(r.date),
      earnings: Number(r.earnings) || 0,
      impressions: Number(r.impressions) || 0,
    }));
  }, [live, useSample]);

  const byApp = useSample ? ADMOB_SAMPLE.topApps : (report.breakdown.rows || []).map((r) => ({
    name: r.name,
    earnings: Number(r.earnings) || 0,
  }));
  const byFormat = useSample ? ADMOB_SAMPLE.byFormat : (report.secondaryBreakdown.rows || []).map((r) => ({
    name: r.name,
    earnings: Number(r.earnings) || 0,
  }));
  const tableDim = report.table.dim || 'app';
  const tableTitle = {
    app: 'Apps',
    ad_unit: 'Ad units',
    format: 'Formats',
    country: 'Countries',
    platform: 'Platforms',
    ad_source: 'Ad sources',
    ad_source_instance: 'Ad source instances',
    mediation_group: 'Mediation groups',
    date: 'Days',
  }[tableDim] || 'Inventory';
  const tableRows = useSample
    ? ADMOB_SAMPLE.tableRows.map((r) => ({
      name: `${r.app} · ${r.adUnit}`,
      impressions: r.impressions,
      clicks: r.clicks,
      earnings: r.earnings,
      ecpm: r.ecpm,
      ctr: r.ctr,
    }))
    : (report.table.rows?.length
      ? report.table.rows
      : (report.breakdown.rows || []).map((r) => ({
        name: r.name,
        impressions: r.impressions,
        clicks: r.clicks,
        earnings: r.earnings,
        ecpm: r.ecpm,
        ctr: r.ctr,
      })));
  const lastSyncAt = report.freshness?.lastSyncAt || live?.lastSyncAt;
  const allowedFilterKeys = useMemo(() => admobFilterKeysForUser(user), [user]);
  const canFilter = visibility.filters !== false && (!allowedFilterKeys || allowedFilterKeys.length > 0);

  const handleCopyLink = async () => {
    await copyReportLink(report.getSharePayload());
    showToast({ message: 'Link copied — opens this exact report' });
  };

  return (
    <div className="dashboard-page page reporting-page reporting-page-v2 product-page product-page--admob">
      <PageHeader
        title="AdMob Dashboard"
        subtitle="See how your apps earn from ads and how that is trending. Pick dates, then press Apply Filter."
      >
        <GoogleSheetsButton />
        {canFilter && (
          <>
            <button type="button" className="btn-outline-action" onClick={handleCopyLink} title="Shareable link — opens this exact report">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              Copy link
            </button>
            <SavePresetButton
              page={PRESET_PAGES.admob}
              userId={user?.id}
              getSnapshot={report.getPresetSnapshot}
              disabled={!canFilter}
              variant="primary"
            />
          </>
        )}
        
        <span className="product-sample-badge" style={{ color: 'var(--muted)', background: 'var(--bg-soft)', borderColor: 'var(--border)', visibility: report.loading ? 'visible' : 'hidden' }} aria-hidden={!report.loading}>
          Loading…
        </span>
      </PageHeader>
      <DataFreshness lastSyncAt={lastSyncAt} productLabel="AdMob" className="dash-freshness" />

      <ProductErrorBox message={report.error} />

      <p className="product-account-chip" title="Active AdMob account">{accountLabel}</p>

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
        savedPage={SAVED_FILTERS_PAGES.admob}
        presetPage={PRESET_PAGES.admob}
        getSavedFilterSnapshot={report.getSavedFilterSnapshot}
        getPresetSnapshot={report.getPresetSnapshot}
        getSharePayload={report.getSharePayload}
        onApplySavedFilter={report.applySavedSnapshot}
        onApplyRecentFilter={report.applyRecentSnapshot}
        timeZone={report.reportingTimeZone}
        enableExtraFilters={false}
        allowedFilterKeys={allowedFilterKeys}
      />

      <ProductSection label="Overview">

        <ProductKpiStrip
        kpis={kpis}
        currency={currency}
        accentColor={ACCENT}
        compareLabel={report.compareLabel}
        loading={report.initialLoading}
      />

      </ProductSection>

      <ProductSection label="Trend">
        <ProductChartCard title="Earnings and impressions by day" hint="How much your apps earned and how many ads were shown each day." wide height={300}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={trend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="admobEarn" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={ACCENT} stopOpacity={0.16} />
                  <stop offset="95%" stopColor={ACCENT} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID} />
              <XAxis dataKey="date" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} />
              <YAxis yAxisId="left" tickFormatter={(v) => formatAxisMoney(v, currency)} tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} />
              <YAxis yAxisId="right" orientation="right" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
              <Legend />
              {report.visibility.revenue !== false ? (
                <Area yAxisId="left" type="monotone" dataKey="earnings" name="Earnings" stroke={ACCENT} fill="url(#admobEarn)" strokeWidth={2} />
              ) : null}
              {report.visibility.impressions !== false ? (
                <Area yAxisId="right" type="monotone" dataKey="impressions" name="Impressions" stroke={CHART_SERIES.secondary || '#737B8C'} fill="transparent" strokeWidth={2} />
              ) : null}
            </AreaChart>
          </ResponsiveContainer>
        </ProductChartCard>
      </ProductSection>

      <ProductSection label="Top performers">
        <div className="charts-grid">
        <ProductChartCard title="Top apps by earnings" hint="Your highest-earning apps in this period." height={240}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byApp} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid {...CHART_GRID} />
                <XAxis dataKey="name" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} interval={0} angle={-15} textAnchor="end" height={50} />
                <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(v) => formatAxisMoney(v, currency)} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v) => money(v)} />
                <Bar dataKey="earnings" name="Earnings" fill={ACCENT} radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </ProductChartCard>
        <ProductChartCard title={report.secondaryBreakdown.dim === 'country' ? 'Earnings by country' : 'Earnings by ad format'} hint={report.secondaryBreakdown.dim === 'country' ? 'Where your earnings come from.' : 'Which ad types (banner, rewarded, etc.) earn the most.'} height={240}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byFormat} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
                <CartesianGrid {...CHART_GRID} horizontal={false} />
                <XAxis type="number" tickFormatter={(v) => formatAxisMoney(v, currency)} tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="name" width={90} tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(v) => money(v)} />
                <Bar dataKey="earnings" name="Earnings" fill={ACCENT} radius={[0, 6, 6, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </ProductChartCard>
      </div>
      </ProductSection>
      <ProductDetailTable
        title={useSample ? 'Ad units (sample)' : tableTitle}
        product="admob"
        dim={useSample ? 'ad_unit' : tableDim}
        currency={currency}
        visibility={report.visibility}
        loading={report.loading}
        rows={tableRows || []}
        emptyMessage="No inventory rows for this range — try last 7 days or Sync now in Admin."
      />
    </div>
  );
}
