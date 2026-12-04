import React from 'react';

export const fmtInr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
export const fmtUsd = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtRatio = (n) => (n === null || n === undefined ? '—' : `${Number(n).toFixed(2)}x`);
export const fmtSignedInr = (n) => {
  const v = Math.round(Number(n) || 0);
  return `${v >= 0 ? '+' : '−'}₹${Math.abs(v).toLocaleString('en-IN')}`;
};

export function SiteSignalBadge({ signal }) {
  const cls = String(signal).toLowerCase().replace(/\s+/g, '-');
  return <span className={`apps-badge apps-badge--signal-${cls}`}>{signal}</span>;
}

export function AdxBadge({ adx }) {
  return <span className="adx-badge">{adx}</span>;
}
