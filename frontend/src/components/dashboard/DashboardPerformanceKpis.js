import React from 'react';
import clsx from 'clsx';
import CountUp from '../ui/CountUp';
import InfoTip from '../ui/InfoTip';

/**
 * Second KPI row: eCPM, Impressions, Viewability.
 * Values/changes come straight from the existing overview summary
 * (impressions, ecpm, viewability and their *Change fields) — no new data or maths.
 */
function Delta({ change, compareLabel, isPoints = false }) {
  if (change === undefined || change === null) return null;
  const n = Number(change);
  if (!Number.isFinite(n) || Math.abs(n) < 0.05) {
    return (
      <span className="gam-overview-delta is-flat">
        No change{compareLabel ? <span className="gam-overview-delta-vs"> {compareLabel}</span> : null}
      </span>
    );
  }
  const down = n < 0;
  return (
    <span className={`gam-overview-delta ${down ? 'down' : 'up'}`}>
      {down ? '▼' : '▲'} {Math.abs(n).toFixed(1)}{isPoints ? ' pts' : '%'}
      {compareLabel ? <span className="gam-overview-delta-vs"> {compareLabel}</span> : null}
    </span>
  );
}

const sym = (c) => (c === 'INR' ? '₹' : 'US$');

export default function DashboardPerformanceKpis({ summary, currency = 'USD', loading = false, compareLabel }) {
  if (!summary) return null;
  const impressions = Number(summary.impressions) || 0;
  const ecpm = Number(summary.ecpm) || 0;
  const viewability = Number(summary.viewability) || 0;

  const tiles = [
    {
      key: 'ecpm', label: 'eCPM', hint: 'Earnings per 1,000 ads shown',
      value: `${sym(currency)}${ecpm.toFixed(2)}`, change: summary.ecpmChange,
    },
    {
      key: 'imps', label: 'Impressions', hint: 'Ads shown to visitors',
      value: impressions.toLocaleString(), change: summary.impressionsChange,
    },
    // Viewability is only meaningful when the source reports it.
    ...(viewability > 0 ? [{
      key: 'view', label: 'Viewability', hint: 'Share of ads actually seen',
      value: `${(viewability <= 1 ? viewability * 100 : viewability).toFixed(1)}%`, change: summary.viewabilityChange, points: true,
    }] : []),
  ];

  return (
    <div className={clsx('gam-overview-card', 'dash-perf-kpis', loading && 'is-loading')}>
      <div className="gam-overview-head">
        <div className="gam-overview-title-row">
          <h3 className="gam-overview-title">Ad Performance</h3>
        </div>
      </div>
      <div className="gam-overview-metrics dash-perf-row">
        {tiles.map((t) => (
          <div key={t.key} className="gam-overview-metric kpi-tile">
            <span className="gam-overview-metric-value"><CountUp>{t.value}</CountUp></span>
            <span className="gam-overview-metric-label">{t.label}<InfoTip term={t.label} /></span>
            <span className="gam-overview-metric-hint">{t.hint}</span>
            {!loading && <Delta change={t.change} compareLabel={compareLabel} isPoints={t.points} />}
          </div>
        ))}
      </div>
    </div>
  );
}
