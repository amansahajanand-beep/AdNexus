import React from 'react';
import ChartHeader from '../ui/ChartHeader';

function money(v, currency = 'USD') {
  const sym = currency === 'INR' ? '₹' : '$';
  const n = parseFloat(v || 0);
  return `${sym}${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Top Domains by Revenue — compact ranked list from the existing charts.revenue
 * domain-revenue data (the same data the previous "Revenue share" donut used).
 */
export default function TopDomainsByRevenue({
  rows = [],
  currency = 'USD',
  loading = false,
  limit = 5,
  title = 'Top Domains by Revenue',
  hint = 'Highest-earning domains for this period',
  emptyText = 'No domain revenue recorded for this range.',
}) {
  const ranked = [...rows]
    .filter((r) => r && r.name)
    .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))
    .slice(0, limit);

  return (
    <div className="chart-card">
      <ChartHeader title={title} hint={hint} />
      {loading ? (
        <div className="skeleton dash-skeleton-chart sm" />
      ) : !ranked.length ? (
        <p className="dash-chart-unavailable" role="status">{emptyText}</p>
      ) : (
        <ol className="dash-top-list">
          {ranked.map((row, idx) => (
            <li key={row.name} className="dash-top-list-item">
              <span className="dash-top-list-rank">{idx + 1}</span>
              <span className="dash-top-list-name" title={row.name}>{row.name}</span>
              <span className="dash-top-list-value">{money(row.value, currency)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
