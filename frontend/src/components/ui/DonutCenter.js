import React from 'react';
import CountUp from './CountUp';

/**
 * Centre label for a donut chart: the share (%) of the largest slice, computed from the same data the chart draws.
 * Renders nothing when there is no positive total, so empty/loading donuts stay clean.
 * Place it inside a `.donut-wrap` (position: relative) that also contains the chart.
 */
export default function DonutCenter({ data, valueKey = 'value', nameKey = 'name', cy = '50%' }) {
  const rows = Array.isArray(data) ? data : [];
  const total = rows.reduce((s, r) => s + (Number(r?.[valueKey]) || 0), 0);
  if (!(total > 0)) return null;
  const top = rows.reduce((a, r) => ((Number(r?.[valueKey]) || 0) > (Number(a?.[valueKey]) || 0) ? r : a), rows[0]);
  const pct = ((Number(top[valueKey]) || 0) / total) * 100;
  return (
    <div className="donut-center" style={{ top: cy }} aria-hidden="true">
      <strong className="donut-center-value"><CountUp>{`${pct.toFixed(1)}%`}</CountUp></strong>
      <span className="donut-center-label" title={String(top[nameKey] ?? '')}>{String(top[nameKey] ?? '')}</span>
    </div>
  );
}
