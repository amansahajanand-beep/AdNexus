import CountUp from './CountUp';
import React from 'react';
import InfoTip from './InfoTip';
import { AreaChart, Area, ResponsiveContainer } from 'recharts';
import { CHART_SERIES } from '../../utils/chartTheme';
import { Icon } from './Icon';

const ICON_FOR = {
  earnings: 'revenue', revenue: 'revenue', impressions: 'impressions', clicks: 'clicks', ecpm: 'ecpm', rpm: 'ecpm',
  'page rpm': 'ecpm', ctr: 'ctr', viewability: 'viewability', 'active view': 'viewability', requests: 'impressions',
  'page views': 'impressions', pageviews: 'impressions', 'match rate': 'ctr', 'fill rate': 'ctr', cpc: 'ecpm', 'cost per click': 'ecpm',
};
const iconFor = (kpi) => ICON_FOR[String(kpi.key || '').toLowerCase()] || ICON_FOR[String(kpi.label || '').toLowerCase()] || 'total';

function formatValue(value, format, currency = 'USD') {
  const n = Number(value) || 0;
  if (format === 'money') {
    const sym = currency === 'INR' ? '\u20B9' : 'US$';
    return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (format === 'percent') {
    return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  }
  return n.toLocaleString();
}

function Delta({ change, compareLabel = 'vs prior' }) {
  if (change === undefined || change === null) return null;
  const n = Number(change);
  if (!Number.isFinite(n) || Math.abs(n) < 0.05) {
    return <span className="gam-overview-delta is-flat">No change</span>;
  }
  const isDown = n < 0;
  const phrase = String(compareLabel || 'vs prior').replace(/^vs\s+/i, '');
  return (
    <span className={`gam-overview-delta ${isDown ? 'down' : 'up'}`}>
      {isDown ? '▼' : '▲'} {Math.abs(n).toFixed(1)}%
      <span className="gam-overview-delta-vs"> vs {phrase}</span>
    </span>
  );
}

function Sparkline({ data = [], color = CHART_SERIES.primary, gradId }) {
  if (!data.length) return <div className="gam-overview-spark gam-overview-spark-empty" aria-hidden />;
  const id = `prod-spark-${gradId}`;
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

const KPI_HINTS = {
  earnings: 'Money your ads earned',
  revenue: 'Money your ads earned',
  impressions: 'Times ads were shown',
  clicks: 'Times visitors clicked an ad',
  ecpm: 'Earnings per 1,000 ads shown',
  ctr: 'Share of ads that were clicked',
  rpm: 'Earnings per 1,000 page views',
  'page rpm': 'Earnings per 1,000 page views',
  'page views': 'Times your pages were opened',
  pageviews: 'Times your pages were opened',
  requests: 'Times an ad was asked for',
  'match rate': 'Share of requests that got an ad',
  'fill rate': 'Share of requests that got an ad',
  viewability: 'Ads that were actually seen',
  'active view': 'Ads that were actually seen',
  'cost per click': 'Average earnings per click',
  cpc: 'Average earnings per click',
};
function kpiHint(kpi) {
  if (kpi.hint) return kpi.hint;
  const k = String(kpi.key || '').toLowerCase();
  const l = String(kpi.label || '').toLowerCase();
  return KPI_HINTS[k] || KPI_HINTS[l] || '';
}

export default function ProductKpiStrip({
  kpis = [],
  currency = 'USD',
  accentColor = CHART_SERIES.primary,
  compareLabel = 'vs prior',
  loading = false,
}) {
  return (
    <div className={`gam-overview-card product-kpi-overview${loading ? ' is-loading' : ''}`} aria-busy={loading || undefined}>
      <div className="gam-overview-metrics">
        {kpis.map((kpi) => (
          <div key={kpi.key} className="gam-overview-metric kpi-tile">
            <div className="kpi-tile-top">
              <span className="kpi-icon-badge" aria-hidden>
                <Icon name={iconFor(kpi)} size={16} className="roi-kpi-icon" />
              </span>
              <InfoTip term={kpi.label} />
            </div>
            <span className="gam-overview-metric-value">
              <CountUp>{formatValue(kpi.value, kpi.format, currency)}</CountUp>
            </span>
            <span className="gam-overview-metric-label">{kpi.label}</span>
            {kpiHint(kpi) ? <span className="gam-overview-metric-hint">{kpiHint(kpi)}</span> : null}
            <Delta change={kpi.change} compareLabel={compareLabel} />
            {!loading && <Sparkline data={kpi.spark || []} color={accentColor} gradId={kpi.key} />}
          </div>
        ))}
      </div>
    </div>
  );
}
