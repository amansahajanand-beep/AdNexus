import React from 'react';
import ChartHeader from './ChartHeader';

/**
 * Shared page building blocks for the AdMob / AdSense pages.
 * They reuse the exact Google Ad Manager Dashboard markup/classes (dash-group, chart-card + ChartHeader,
 * error-box) so all three products share one design language.
 */

/** Titled section — same wrapper the GAM Dashboard uses for Overview / Trend / Top performers. */
export function ProductSection({ label, children }) {
  return (
    <section className="dash-group" aria-label={label}>
      <h3 className="dash-group-label">{label}</h3>
      {children}
    </section>
  );
}

/** Chart card with the standard GAM chart header (title, hint, PNG export). */
export function ProductChartCard({ title, hint, wide = false, height = 300, children }) {
  return (
    <div className={`chart-card${wide ? ' wide' : ''}`}>
      <ChartHeader title={title} hint={hint} />
      <div className="chart-card-body" style={{ height }}>{children}</div>
    </div>
  );
}

/** Same error banner the GAM Dashboard shows. */
export function ProductErrorBox({ message, title = 'Couldn’t load live metrics' }) {
  if (!message) return null;
  return (
    <div className="error-box dash-error-box" role="alert">
      <div className="dash-error-copy">
        <strong>{title}</strong>
        <span>{message}</span>
      </div>
    </div>
  );
}
