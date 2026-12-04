import React from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import CountUp from '../ui/CountUp';
import InfoTip from '../ui/InfoTip';
import { KpiIcon } from '../ui/Icon';
import { pctChange } from '../../utils/periodCompare';

/**
 * Four-card business overview: Total Revenue, Total Ad Spend, Net Profit, ROI.
 * Revenue reuses the exact GAM overview summary field already used elsewhere on this page.
 * Spend/Profit/ROI come from the existing /roi/summary values (roiService.js), unchanged:
 * totalCost = adsSpend + otherExpenses, profit = earn - totalCost,
 * roiPercent = (earn - totalCost) / totalCost * 100.
 */

function moneyCompact(v, currency = 'USD') {
  const sym = currency === 'INR' ? '₹' : 'US$';
  const n = parseFloat(v);
  const sign = Number.isFinite(n) && n < 0 ? '-' : '';
  const abs = Math.abs(Number.isFinite(n) ? n : 0);
  return `${sign}${sym}${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Delta({ change, loading, compareLabel, invert = false, isPoints = false }) {
  if (loading || change === undefined || change === null) return null;
  const n = Number(change);
  if (!Number.isFinite(n) || Math.abs(n) < 0.05) {
    return (
      <span className="gam-overview-delta is-flat">
        No change
        {compareLabel ? <span className="gam-overview-delta-vs"> {compareLabel}</span> : null}
      </span>
    );
  }
  const isDown = n < 0;
  const magnitude = Math.abs(n).toFixed(1);
  const label = isPoints ? `${magnitude} pts` : `${magnitude}%`;
  // "invert" = lower is better (Spend): swap the color, never the arrow direction.
  const colorClass = invert ? (isDown ? 'up' : 'down') : (isDown ? 'down' : 'up');
  return (
    <span className={`gam-overview-delta ${colorClass}`}>
      {isDown ? '▼' : '▲'} {label}
      {compareLabel ? <span className="gam-overview-delta-vs"> {compareLabel}</span> : null}
    </span>
  );
}

function KpiTile({ kpi }) {
  const {
    key, label, value, hint, tipTerm, tipText, change, invert, isPoints,
    loading, negative, unavailable, compareLabel,
  } = kpi;
  return (
    <div className={clsx('gam-overview-metric', 'kpi-tile', unavailable && 'kpi-tile--unavailable')}>
      <div className="kpi-tile-top">
        <span className="kpi-icon-badge" aria-hidden>
          <KpiIcon name={key} size={16} />
        </span>
        <InfoTip term={tipTerm || label} text={tipText} title={label} />
      </div>
      <span className={clsx('gam-overview-metric-value', negative && 'is-negative')}>
        <CountUp>{value}</CountUp>
      </span>
      <span className="gam-overview-metric-label">{label}</span>
      {hint ? <span className="gam-overview-metric-hint">{hint}</span> : null}
      <Delta change={change} loading={loading} compareLabel={compareLabel} invert={invert} isPoints={isPoints} />
    </div>
  );
}

export default function DashboardFinanceKpis({
  summary = {},
  currency = 'USD',
  loading = false,
  compareLabel = 'vs prior period',
  roiSummary = null,
  roiPrevSummary = null,
  roiLoading = false,
  roiUnavailable = false,
  roiUnavailableReason = 'Not available for this selection',
}) {
  const hasRoi = !roiUnavailable && roiSummary != null;
  const totalCost = hasRoi ? Number(roiSummary.totalCost) || 0 : null;
  const zeroCost = hasRoi && totalCost <= 0;
  const hasPrev = hasRoi && roiPrevSummary != null;

  const spendDelta = hasPrev ? pctChange(roiSummary.totalCost, roiPrevSummary.totalCost) : null;
  const profitDelta = hasPrev ? pctChange(roiSummary.profit, roiPrevSummary.profit) : null;
  const roiPtsDelta = (hasPrev && roiSummary.roiPercent != null && roiPrevSummary.roiPercent != null)
    ? +(Number(roiSummary.roiPercent) - Number(roiPrevSummary.roiPercent)).toFixed(1)
    : null;

  const spin = loading ? <span className="skeleton kpi-skeleton-bar" aria-label="Loading" /> : null;
  const roiSpin = roiLoading ? <span className="skeleton kpi-skeleton-bar" aria-label="Loading">{' '}</span> : null;

  const cards = [
    {
      key: 'revenue',
      label: 'Total Revenue',
      value: loading ? spin : moneyCompact(summary.revenue ?? summary.selectRange, currency),
      change: summary.revenueChange ?? summary.selectRangeChange,
      hint: 'Money your ads earned',
      loading,
    },
    {
      key: 'spend',
      label: 'Total Ad Spend',
      value: !hasRoi ? '—' : (roiLoading ? roiSpin : moneyCompact(totalCost, currency)),
      change: spendDelta,
      invert: true,
      tipText: 'Google Ads spend plus other recorded expenses for this period.',
      hint: !hasRoi ? roiUnavailableReason : 'Ad spend + other recorded expenses',
      loading: roiLoading,
      unavailable: !hasRoi,
    },
    {
      key: 'profit',
      label: 'Net Profit',
      value: !hasRoi
        ? '—'
        : (zeroCost ? '—' : (roiLoading ? roiSpin : moneyCompact(roiSummary.profit, currency))),
      change: profitDelta,
      tipTerm: 'Net Profit',
      hint: !hasRoi ? roiUnavailableReason : (zeroCost ? 'No spend recorded this period' : 'Revenue minus total spend'),
      negative: hasRoi && !zeroCost && Number(roiSummary.profit) < 0,
      loading: roiLoading,
      unavailable: !hasRoi,
    },
    {
      key: 'roi',
      label: 'ROI %',
      value: !hasRoi
        ? '—'
        : (zeroCost || roiSummary.roiPercent == null ? '—' : (roiLoading ? roiSpin : `${Number(roiSummary.roiPercent).toFixed(1)}%`)),
      change: roiPtsDelta,
      isPoints: true,
      tipTerm: 'ROI',
      hint: !hasRoi
        ? roiUnavailableReason
        : (zeroCost ? 'No spend recorded this period' : 'Net profit as a share of total spend'),
      negative: hasRoi && !zeroCost && roiSummary.roiPercent != null && Number(roiSummary.roiPercent) < 0,
      loading: roiLoading,
      unavailable: !hasRoi,
    },
  ];

  return (
    <div className={clsx('gam-overview-card', 'dash-finance-kpis', loading && 'is-loading')}>
      <div className="gam-overview-head">
        <div className="gam-overview-title-row">
          <h3 className="gam-overview-title">Business Overview</h3>
          {(loading || roiLoading) && <span className="overview-loading-badge" aria-live="polite">{'Fetching…'}</span>}
        </div>
      </div>
      <div className="gam-overview-metrics dash-kpi-row dash-kpi-row--primary">
        {cards.map((k) => <KpiTile key={k.key} kpi={{ ...k, compareLabel }} />)}
      </div>
      <div className="gam-overview-foot">
        <Link to="/reporting" className="gam-overview-link">View in reporting</Link>
        {hasRoi && <Link to="/roi" className="gam-overview-link">View ROI detail</Link>}
      </div>
    </div>
  );
}
