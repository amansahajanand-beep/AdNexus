import React from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import CountUp from './CountUp';
import { AreaChart, Area, ResponsiveContainer } from 'recharts';
import { CHART_SERIES } from '../../utils/chartTheme';
import InfoTip from './InfoTip';
import { KpiIcon } from './Icon';

function formatCompact(n) {
  const v = Math.abs(Number(n) || 0);
  return v.toLocaleString();
}

function moneyCompact(v, currency = 'USD') {
  const sym = currency === 'INR' ? '\u20B9' : 'US$';
  const n = Math.abs(parseFloat(v) || 0);
  return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Delta({ change, loading, compareLabel }) {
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
  const pct = Math.abs(n).toFixed(1);
  return (
    <span className={`gam-overview-delta ${isDown ? 'down' : 'up'}`}>
      {isDown ? '▼' : '▲'} {pct}%
      {compareLabel ? <span className="gam-overview-delta-vs"> {compareLabel}</span> : null}
    </span>
  );
}

function Sparkline({ data = [], color = CHART_SERIES.primary, gradId = 'spark' }) {
  if (!data.length) return <div className="gam-overview-spark gam-overview-spark-empty" aria-hidden />;
  const id = `spark-${gradId}`;
  return (
    <div className="gam-overview-spark" aria-hidden>
      <ResponsiveContainer width="100%" height={36}>
        <AreaChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.28} />
              <stop offset="95%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="v"
            stroke={color}
            strokeWidth={1.5}
            fill={`url(#${id})`}
           
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Network overview KPIs — Stripe/Mixpanel-style metric strip with sparklines.
 */
export default function GamOverviewCard({
  summary = {},
  currency = 'USD',
  loading = false,
  sparkSeries = [],
  compareLabel = 'vs prior period',
}) {
  const spin = <span className="skeleton kpi-skeleton-bar" aria-label="Loading">{' '}</span>; // shimmer bar comes from .is-loading CSS
  const sparks = {
    impressions: sparkSeries.map((d) => ({ v: Number(d.impressions) || 0 })),
    revenue: sparkSeries.map((d) => ({ v: Number(d.revenue) || 0 })),
    ecpm: sparkSeries.map((d) => ({ v: Number(d.ecpm) || 0 })),
    viewability: sparkSeries.map((d) => ({ v: Number(d.viewability) || 0 })),
  };

  const kpis = [
    {
      label: 'Impressions',
      value: loading ? spin : formatCompact(summary.impressions),
      change: summary.impressionsChange,
      spark: sparks.impressions,
      color: CHART_SERIES.primary,
      key: 'impressions',
      hint: 'Ads shown to visitors',
    },
    {
      label: 'Revenue',
      value: loading ? spin : moneyCompact(summary.revenue ?? summary.selectRange, currency),
      change: summary.revenueChange ?? summary.selectRangeChange,
      spark: sparks.revenue,
      color: CHART_SERIES.secondary,
      key: 'revenue',
      hint: 'Money your ads earned',
    },
    {
      label: 'eCPM',
      value: loading ? spin : moneyCompact(summary.ecpm, currency),
      change: summary.ecpmChange,
      spark: sparks.ecpm,
      color: CHART_SERIES.accent,
      key: 'ecpm',
      hint: 'Earnings per 1,000 ads',
    },
    {
      label: 'Viewability',
      value: loading ? spin : `${Number(summary.viewability || 0).toFixed(1)}%`,
      change: summary.viewabilityChange,
      spark: sparks.viewability,
      color: CHART_SERIES.muted,
      key: 'viewability',
      hint: 'Ads that were actually seen',
    },
  ];

  return (
    <div className={clsx('gam-overview-card', loading && 'is-loading')}>
      <div className="gam-overview-head">
        <div className="gam-overview-title-row">
          <h3 className="gam-overview-title">Overview</h3>
          {loading && <span className="overview-loading-badge" aria-live="polite">Fetching…</span>}
        </div>
        <span className="gam-overview-select" aria-label="Overview breakdown" title="These totals cover your programmatic ad demand channels">Programmatic channels</span>
      </div>
      <p className="section-desc">Totals for your selected dates, compared with the comparison period. Green ▲ means up, red ▼ means down.</p>
      <div className="gam-overview-metrics">
        {kpis.map((k) => (
          <div key={k.label} className="gam-overview-metric kpi-tile">
            <div className="kpi-tile-top">
              <span className="kpi-icon-badge" aria-hidden>
                <KpiIcon name={k.key === 'revenue' ? 'revenue' : k.key} size={16} />
              </span>
              <InfoTip term={k.label} />
            </div>
            <span className="gam-overview-metric-value"><CountUp>{k.value}</CountUp></span>
            <span className="gam-overview-metric-label">{k.label}</span>
            {k.hint ? <span className="gam-overview-metric-hint">{k.hint}</span> : null}
            <Delta change={k.change} loading={loading} compareLabel={compareLabel} />
            {!loading && <Sparkline data={k.spark} color={k.color} gradId={k.key} />}
          </div>
        ))}
      </div>
      <div className="gam-overview-foot">
        <Link to="/reporting" className="gam-overview-link">View in reporting</Link>
      </div>
    </div>
  );
}
