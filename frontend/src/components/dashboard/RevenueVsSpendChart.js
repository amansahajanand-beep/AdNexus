import React from 'react';
import {
  ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';
import ChartHeader from '../ui/ChartHeader';
import ScrollableChart from '../ui/ScrollableChart';
import {
  formatAxisMoney, yAxisWidthForValues, dateAxisProps, chartMargins,
} from '../../utils/chartAxis';
import { CHART_SERIES, CHART_GRID, CHART_AXIS_TICK, CHART_TOOLTIP_STYLE } from '../../utils/chartTheme';

function money(v, currency = 'USD') {
  const sym = currency === 'INR' ? '₹' : '$';
  const n = parseFloat(v || 0);
  return `${sym}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Revenue vs Ad Spend — daily Revenue (bars, from the existing Dashboard trend) against
 * daily Ad Spend (line, aggregated client-side from the real per-day rows the existing
 * /roi/summary?breakdownOnly=1 endpoint already returns, countryTargetDailyBreakdown).
 * Never shown with fabricated/distributed-from-total numbers — if daily spend isn't
 * available for the current selection, the caller passes `unavailable` instead of `data`.
 */
export default function RevenueVsSpendChart({
  data = [],
  currency = 'USD',
  isNarrow = false,
  loading = false,
  unavailable = false,
  unavailableReason = 'Ad spend data is not available for this selection.',
  onHide,
}) {
  const hasData = !unavailable && Array.isArray(data) && data.some((d) => Number(d.revenue) > 0 || Number(d.spend) > 0);

  return (
    <div className="chart-card wide">
      <ChartHeader
        title="Revenue vs Ad Spend"
        hint="Bars show daily revenue; the line shows daily ad spend from Google Ads"
        onHide={onHide}
      />
      {loading ? (
        <div className="skeleton dash-skeleton-chart" />
      ) : !hasData ? (
        <p className="dash-chart-unavailable" role="status">
          {unavailable ? unavailableReason : 'No revenue or spend recorded for this range yet.'}
        </p>
      ) : (
        <ScrollableChart pointCount={data.length} isNarrow={isNarrow} height={isNarrow ? 300 : 300}>
          <ComposedChart
            data={data}
            margin={chartMargins({
              isNarrow,
              yWidth: yAxisWidthForValues(data.map((d) => Number(d.revenue) || 0), 'money', { isNarrow }),
              rightWidth: yAxisWidthForValues(data.map((d) => Number(d.spend) || 0), 'money', { isNarrow }),
            })}
          >
            <CartesianGrid strokeDasharray={CHART_GRID.strokeDasharray} stroke={CHART_GRID.stroke} />
            <XAxis dataKey="date" {...dateAxisProps(data.length, { isNarrow, dates: data.map((d) => d.date) })} />
            <YAxis
              yAxisId="left"
              tick={{ ...CHART_AXIS_TICK, fontSize: isNarrow ? 10 : 11 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => formatAxisMoney(v, currency)}
              width={yAxisWidthForValues(data.map((d) => Number(d.revenue) || 0), 'money', { isNarrow })}
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              tick={{ ...CHART_AXIS_TICK, fontSize: isNarrow ? 10 : 11 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => formatAxisMoney(v, currency)}
              width={yAxisWidthForValues(data.map((d) => Number(d.spend) || 0), 'money', { isNarrow })}
            />
            <Tooltip
              contentStyle={CHART_TOOLTIP_STYLE}
              labelFormatter={(label) => String(label || '')}
              formatter={(v, name) => [money(v, currency), name]}
            />
            <Legend />
            <Bar yAxisId="left" dataKey="revenue" name="Revenue" fill={CHART_SERIES.primary} radius={[4, 4, 0, 0]} maxBarSize={isNarrow ? 14 : 28} />
            <Line yAxisId="right" type="monotone" dataKey="spend" name="Ad Spend" stroke={CHART_SERIES.danger || CHART_SERIES.accent} strokeWidth={2} dot={false} />
          </ComposedChart>
        </ScrollableChart>
      )}
    </div>
  );
}
