import React from 'react';

/**
 * Shared loading skeletons. They render only while a real request is in flight (callers pass their own
 * `loading` flag) — no timers, no fake progress. Shapes mirror the content they stand in for so nothing shifts
 * when the real data arrives. Styling (shimmer) lives in styles/motion.css under `.sk-*`.
 */
export function SkeletonBlock({ height = 16, width = '100%', radius, style, className = '' }) {
  return (
    <div
      className={`skeleton ${className}`.trim()}
      style={{ height, width, ...(radius != null ? { borderRadius: radius } : {}), ...style }}
      aria-hidden="true"
    />
  );
}

export function SkeletonKpiRow({ count = 4, label = 'Loading metrics' }) {
  return (
    <div className="sk-kpis" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="sk-kpi">
          <SkeletonBlock height={34} width={34} radius={10} />
          <SkeletonBlock height={26} width="62%" />
          <SkeletonBlock height={11} width="38%" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonChart({ height = 240, label = 'Loading chart' }) {
  return (
    <div className="sk-chart" role="status" aria-busy="true" aria-label={label}>
      <SkeletonBlock height={14} width="32%" />
      <SkeletonBlock height={height} radius={12} />
    </div>
  );
}

export function SkeletonTable({ rows = 6, cols = 5, label = 'Loading table' }) {
  return (
    <div className="sk-table" role="status" aria-busy="true" aria-label={label}>
      <div className="sk-table-row sk-table-head">
        {Array.from({ length: cols }).map((_, j) => <SkeletonBlock key={j} height={12} width="60%" />)}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="sk-table-row">
          {Array.from({ length: cols }).map((__, j) => <SkeletonBlock key={j} height={14} width={j === 0 ? '80%' : '55%'} />)}
        </div>
      ))}
    </div>
  );
}

export function SkeletonText({ lines = 3, label = 'Loading' }) {
  return (
    <div className="sk-text" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: lines }).map((_, i) => (
        <SkeletonBlock key={i} height={13} width={i === lines - 1 ? '55%' : '100%'} />
      ))}
    </div>
  );
}

/** Whole-page placeholder: header, KPI row, chart and table. Used while the session itself is loading. */
export function SkeletonPage() {
  return (
    <div className="sk-page" role="status" aria-busy="true" aria-label="Loading">
      <div className="sk-page-head">
        <SkeletonBlock height={30} width="26%" radius={9} />
        <SkeletonBlock height={14} width="48%" />
      </div>
      <SkeletonKpiRow />
      <SkeletonChart />
      <SkeletonTable />
    </div>
  );
}
