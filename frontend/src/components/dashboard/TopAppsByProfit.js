import React from 'react';
import ChartHeader from '../ui/ChartHeader';

function money(v, currency = 'USD') {
  const sym = currency === 'INR' ? '₹' : '$';
  const n = parseFloat(v || 0);
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Top Apps by Profit — ranks apps by (earn - ad spend), aggregated client-side from the
 * existing /roi/summary breakdown's real per-app rows (countryTargetBreakdown, targetType
 * 'app', summed across countries). Not the mock-data /apps flow — this is live ROI data.
 * "Profit" here is earn minus ad spend only: other/general expenses are typically not
 * attributed to one app in this data, so they are not subtracted at this row level —
 * the Net Profit KPI card (which does include them) is the whole-account figure.
 */
export default function TopAppsByProfit({
  rows = [],
  currency = 'USD',
  loading = false,
  unavailable = false,
  unavailableReason = 'App-level ROI data is not available for this selection.',
  limit = 5,
}) {
  const ranked = [...rows]
    .filter((r) => r && r.targetKey)
    .sort((a, b) => (Number(b.profit) || 0) - (Number(a.profit) || 0))
    .slice(0, limit);

  return (
    <div className="chart-card">
      <ChartHeader
        title="Top Apps by Profit"
        hint="Earn minus ad spend, by app — from your ROI data"
      />
      {loading ? (
        <div className="skeleton dash-skeleton-chart sm" />
      ) : unavailable ? (
        <p className="dash-chart-unavailable" role="status">{unavailableReason}</p>
      ) : !ranked.length ? (
        <p className="dash-chart-unavailable" role="status">No app spend or earnings recorded for this range.</p>
      ) : (
        <ol className="dash-top-list">
          {ranked.map((row, idx) => {
            const negative = Number(row.profit) < 0;
            return (
              <li key={row.targetKey} className="dash-top-list-item">
                <span className="dash-top-list-rank">{idx + 1}</span>
                <span className="dash-top-list-name" title={row.targetKey}>{row.targetKey}</span>
                <span className="dash-top-list-sub">
                  {money(row.earn, currency)} earned &middot; {money(row.adsSpend, currency)} spent
                </span>
                <span className={`dash-top-list-value${negative ? ' is-negative' : ''}`}>
                  {money(row.profit, currency)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
